use std::{convert::Infallible, net::SocketAddr, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::Request as AxumRequest,
    http::{HeaderMap, HeaderValue, Response, StatusCode},
    routing::get,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use bytes::Bytes;
use chiru_wreq_bridge::{AppState, MAX_REQUEST_BODY, app};
use futures_util::stream;
use http_body_util::BodyExt;
use tokio::{net::TcpListener, task::JoinHandle, time::{sleep, timeout}};
use tower::ServiceExt;

const TOKEN: &str = "test-token-with-at-least-thirty-two-characters";

async fn mock_ok() -> Response<Body> {
    let mut response = Response::new(Body::from("payload"));
    response.headers_mut().insert(
        "x-upstream-result",
        HeaderValue::from_static("preserved"),
    );
    response
}

async fn mock_status() -> Response<Body> {
    let mut response = Response::new(Body::from("rate limited"));
    *response.status_mut() = StatusCode::TOO_MANY_REQUESTS;
    response
}

async fn mock_redirect() -> Response<Body> {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::FOUND;
    response.headers_mut().insert(
        "location",
        HeaderValue::from_static("/payload"),
    );
    response
}

async fn mock_echo(headers: HeaderMap) -> String {
    headers
        .get("x-request-marker")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("missing")
        .to_owned()
}

async fn mock_stream() -> Response<Body> {
    let chunks = stream::unfold(0_u8, |state| async move {
        match state {
            0 => Some((Ok::<Bytes, Infallible>(Bytes::from_static(b"first")), 1)),
            1 => {
                sleep(Duration::from_millis(300)).await;
                Some((Ok(Bytes::from_static(b"second")), 2))
            }
            _ => None,
        }
    });
    Response::new(Body::from_stream(chunks))
}

async fn start_mock_server() -> (SocketAddr, JoinHandle<()>) {
    let router = Router::new()
        .route("/payload", get(mock_ok))
        .route("/status", get(mock_status))
        .route("/redirect", get(mock_redirect))
        .route("/echo", get(mock_echo))
        .route("/stream", get(mock_stream));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let task = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    (address, task)
}

fn encode(value: &str) -> String {
    URL_SAFE_NO_PAD.encode(value.as_bytes())
}

fn bridge_request(
    token: Option<&str>,
    target: &str,
    method: &str,
    headers: &[(&str, &str)],
    body: Body,
) -> AxumRequest<Body> {
    let header_list: Vec<(&str, &str)> = headers.to_vec();
    let encoded_headers = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header_list).unwrap());
    let mut builder = AxumRequest::builder()
        .method("POST")
        .uri("/request")
        .header("x-chiru-target-url", encode(target))
        .header("x-chiru-target-method", method)
        .header("x-chiru-target-headers", encoded_headers);

    if let Some(token) = token {
        builder = builder.header("x-chiru-token", token);
    }

    builder.body(body).unwrap()
}

async fn bridge_app() -> Router {
    app(AppState::new(TOKEN.to_owned()).unwrap())
}

#[tokio::test]
async fn rejects_missing_or_wrong_token() {
    let router = bridge_app().await;
    let request = bridge_request(None, "http://example.com/", "GET", &[], Body::empty());
    let response = router.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn rejects_non_http_scheme_and_unsupported_method() {
    let router = bridge_app().await;
    let invalid_scheme = bridge_request(Some(TOKEN), "ftp://example.com/file", "GET", &[], Body::empty());
    assert_eq!(
        router.clone().oneshot(invalid_scheme).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );

    let invalid_method = bridge_request(Some(TOKEN), "https://example.com/file", "TRACE", &[], Body::empty());
    assert_eq!(
        router.oneshot(invalid_method).await.unwrap().status(),
        StatusCode::BAD_REQUEST
    );
}

#[tokio::test]
async fn rejects_request_body_over_one_mib() {
    let router = bridge_app().await;
    let oversized = Body::from(vec![b'x'; MAX_REQUEST_BODY + 1]);
    let request = bridge_request(
        Some(TOKEN),
        "https://example.com/upload",
        "POST",
        &[],
        oversized,
    );
    let response = router.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn forwards_headers_and_streamed_response_body() {
    let (address, server) = start_mock_server().await;
    let router = bridge_app().await;
    let target = format!("http://{address}/echo");
    let request = bridge_request(
        Some(TOKEN),
        &target,
        "GET",
        &[("x-request-marker", "from-yt-dlp")],
        Body::empty(),
    );
    let response = router.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["x-chiru-remote-status"], "200");
    assert_eq!(response.into_body().collect().await.unwrap().to_bytes(), "from-yt-dlp");

    server.abort();
}

#[tokio::test]
async fn preserves_upstream_status_and_follows_redirects() {
    let (address, server) = start_mock_server().await;
    let router = bridge_app().await;

    let status_request = bridge_request(
        Some(TOKEN),
        &format!("http://{address}/status"),
        "GET",
        &[],
        Body::empty(),
    );
    let status_response = router.clone().oneshot(status_request).await.unwrap();
    assert_eq!(status_response.status(), StatusCode::OK);
    assert_eq!(status_response.headers()["x-chiru-remote-status"], "429");

    let redirect_request = bridge_request(
        Some(TOKEN),
        &format!("http://{address}/redirect"),
        "GET",
        &[],
        Body::empty(),
    );
    let redirect_response = router.oneshot(redirect_request).await.unwrap();
    assert_eq!(redirect_response.status(), StatusCode::OK);
    assert_eq!(redirect_response.headers()["x-chiru-remote-status"], "200");
    assert!(redirect_response.headers()["x-chiru-final-url"].as_bytes().ends_with(b"/payload"));
    assert_eq!(
        redirect_response.into_body().collect().await.unwrap().to_bytes(),
        "payload"
    );

    server.abort();
}

#[tokio::test]
async fn yields_stream_chunks_without_waiting_for_complete_body() {
    let (address, server) = start_mock_server().await;
    let router = bridge_app().await;
    let request = bridge_request(
        Some(TOKEN),
        &format!("http://{address}/stream"),
        "GET",
        &[],
        Body::empty(),
    );
    let response = router.oneshot(request).await.unwrap();
    let mut body = response.into_body();

    let first = timeout(Duration::from_millis(180), body.frame())
        .await
        .expect("first response chunk should arrive before the delayed second chunk")
        .unwrap()
        .unwrap()
        .into_data()
        .unwrap();
    assert_eq!(first, Bytes::from_static(b"first"));

    let second = timeout(Duration::from_secs(2), body.frame())
        .await
        .expect("second response chunk should eventually arrive")
        .unwrap()
        .unwrap()
        .into_data()
        .unwrap();
    assert_eq!(second, Bytes::from_static(b"second"));

    server.abort();
}
