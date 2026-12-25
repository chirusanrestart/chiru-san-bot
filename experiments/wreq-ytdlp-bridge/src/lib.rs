use std::{io, sync::Arc, time::Duration};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::State,
    http::{HeaderMap, HeaderName, HeaderValue, Request, Response, StatusCode},
    routing::post,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use url::Url;
use wreq::{Client, Method, redirect::Policy};
use wreq_util::Emulation;

pub const MAX_REQUEST_BODY: usize = 1 << 20;
const MAX_HEADER_METADATA: usize = 64 << 10;
const MAX_TARGET_METHOD: usize = 16;

const HOP_BY_HOP_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

#[derive(Clone)]
pub struct AppState {
    token: Arc<str>,
    client: Client,
}

impl AppState {
    pub fn new(token: String) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        if token.len() < 32 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "bridge token must contain at least 32 characters",
            ).into());
        }

        let client = Client::builder()
            .emulation(Emulation::Chrome147)
            .redirect(Policy::limited(10))
            .no_proxy()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(30))
            .cookie_store(true)
            .no_gzip()
            .no_brotli()
            .no_deflate()
            .no_zstd()
            .build()?;

        Ok(Self {
            token: Arc::from(token),
            client,
        })
    }
}

#[derive(Deserialize)]
struct ForwardedHeader(String, String);

pub fn app(state: AppState) -> Router {
    Router::new()
        .route("/request", post(proxy_request))
        .with_state(state)
}

fn error_response(status: StatusCode, message: &'static str) -> Response<Body> {
    let mut response = Response::new(Body::from(message));
    *response.status_mut() = status;
    response.headers_mut().insert(
        HeaderName::from_static("content-type"),
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}

fn token_matches(supplied: &str, expected: &str) -> bool {
    let supplied = supplied.as_bytes();
    let expected = expected.as_bytes();
    if supplied.len() != expected.len() {
        return false;
    }

    supplied
        .iter()
        .zip(expected)
        .fold(0_u8, |difference, (left, right)| difference | (left ^ right))
        == 0
}

fn decode_header(headers: &HeaderMap, name: &'static str) -> Result<String, Response<Body>> {
    let value = headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| error_response(StatusCode::BAD_REQUEST, "missing bridge metadata"))?;

    let decoded = URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| error_response(StatusCode::BAD_REQUEST, "invalid bridge metadata"))?;

    String::from_utf8(decoded)
        .map_err(|_| error_response(StatusCode::BAD_REQUEST, "invalid bridge metadata encoding"))
}

async fn proxy_request(
    State(state): State<AppState>,
    request: Request<Body>,
) -> Response<Body> {
    let (parts, body) = request.into_parts();

    let supplied_token = parts
        .headers
        .get("x-chiru-token")
        .and_then(|value| value.to_str().ok());
    if !supplied_token.is_some_and(|value| token_matches(value, &state.token)) {
        return error_response(StatusCode::UNAUTHORIZED, "bridge authentication failed");
    }

    let target_url = match decode_header(&parts.headers, "x-chiru-target-url") {
        Ok(value) => value,
        Err(response) => return response,
    };
    let parsed_url = match Url::parse(&target_url) {
        Ok(value) if matches!(value.scheme(), "http" | "https") && value.host_str().is_some() => value,
        _ => return error_response(StatusCode::BAD_REQUEST, "only absolute HTTP and HTTPS URLs are supported"),
    };
    if !parsed_url.username().is_empty() || parsed_url.password().is_some() {
        return error_response(StatusCode::BAD_REQUEST, "URL credentials must be sent through HTTP headers");
    }

    let target_method = match parts.headers.get("x-chiru-target-method") {
        Some(value) if value.as_bytes().len() <= MAX_TARGET_METHOD => value,
        _ => return error_response(StatusCode::BAD_REQUEST, "missing or invalid target method"),
    };
    let method = match Method::from_bytes(target_method.as_bytes()) {
        Ok(value)
            if matches!(
                value,
                Method::GET | Method::HEAD | Method::POST | Method::PUT | Method::PATCH | Method::DELETE | Method::OPTIONS
            ) => value,
        _ => return error_response(StatusCode::BAD_REQUEST, "unsupported HTTP method"),
    };

    let encoded_headers = match parts.headers.get("x-chiru-target-headers") {
        Some(value) if value.as_bytes().len() <= MAX_HEADER_METADATA => value,
        _ => return error_response(StatusCode::BAD_REQUEST, "missing or oversized target headers"),
    };
    let header_bytes = match URL_SAFE_NO_PAD.decode(encoded_headers.as_bytes()) {
        Ok(value) if value.len() <= MAX_HEADER_METADATA => value,
        _ => return error_response(StatusCode::BAD_REQUEST, "invalid or oversized target headers"),
    };
    let forwarded_headers: Vec<ForwardedHeader> = match serde_json::from_slice(&header_bytes) {
        Ok(value) => value,
        Err(_) => return error_response(StatusCode::BAD_REQUEST, "invalid target header list"),
    };

    let request_body = match to_bytes(body, MAX_REQUEST_BODY).await {
        Ok(value) => value,
        Err(_) => return error_response(StatusCode::PAYLOAD_TOO_LARGE, "request body exceeds the 1 MiB limit"),
    };

    let mut outgoing = state.client.request(method, parsed_url.as_str());
    for ForwardedHeader(name, value) in forwarded_headers {
        let normalized_name = name.to_ascii_lowercase();
        if HOP_BY_HOP_HEADERS.contains(&normalized_name.as_str())
            || matches!(normalized_name.as_str(), "host" | "content-length")
        {
            continue;
        }
        outgoing = outgoing.header(name, value);
    }
    outgoing = outgoing.body(request_body);

    let upstream = match outgoing.send().await {
        Ok(response) => response,
        Err(error) => {
            eprintln!("[Chiru wreq] upstream request failed: {error}");
            return error_response(StatusCode::BAD_GATEWAY, "upstream request failed");
        }
    };

    let remote_status = upstream.status().as_u16();
    let remote_url = upstream.url().as_str().to_owned();
    let response_headers: Vec<(String, Vec<u8>)> = upstream
        .headers()
        .iter()
        .map(|(name, value)| (name.as_str().to_owned(), value.as_bytes().to_vec()))
        .collect();
    let body_stream = upstream.bytes_stream();

    let mut response = Response::new(Body::from_stream(body_stream));
    *response.status_mut() = StatusCode::OK;

    for (name_text, value_bytes) in response_headers {
        if HOP_BY_HOP_HEADERS.contains(&name_text.as_str())
            || matches!(name_text.as_str(), "x-chiru-remote-status" | "x-chiru-final-url")
        {
            continue;
        }
        let Ok(response_name) = HeaderName::from_bytes(name_text.as_bytes()) else {
            continue;
        };
        let Ok(response_value) = HeaderValue::from_bytes(&value_bytes) else {
            continue;
        };
        response.headers_mut().append(response_name, response_value);
    }

    response.headers_mut().insert(
        HeaderName::from_static("x-chiru-remote-status"),
        HeaderValue::from_str(&remote_status.to_string()).expect("decimal status is a valid header"),
    );
    if let Ok(value) = HeaderValue::from_str(&remote_url) {
        response.headers_mut().insert(HeaderName::from_static("x-chiru-final-url"), value);
    }
    response
}
