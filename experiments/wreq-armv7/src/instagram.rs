use futures_util::StreamExt;
use std::{
    error::Error,
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    fs::{self, OpenOptions},
    io::AsyncWriteExt,
};
use wreq::{redirect::Policy, Client, Response};
use wreq_util::Emulation;

const MAX_PAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES: u64 = 512 * 1024 * 1024;

fn invalid_data(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn https_host(value: &str) -> Option<String> {
    let scheme = value.get(..8)?;
    if !scheme.eq_ignore_ascii_case("https://") {
        return None;
    }
    let rest = &value[8..];
    let authority = rest.split(|character| matches!(character, '/' | '?' | '#')).next()?;
    let host = authority.rsplit('@').next()?.split(':').next()?.trim_end_matches('.');
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn is_instagram_page_url(value: &str) -> bool {
    let Some(host) = https_host(value) else {
        return false;
    };
    host == "instagram.com"
        || host.ends_with(".instagram.com")
        || host == "instagr.am"
        || host.ends_with(".instagr.am")
}

fn is_instagram_media_url(value: &str) -> bool {
    let Some(host) = https_host(value) else {
        return false;
    };
    host == "cdninstagram.com"
        || host.ends_with(".cdninstagram.com")
        || host == "fbcdn.net"
        || host.ends_with(".fbcdn.net")
}

fn html_unescape(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&#x2F;", "/")
        .replace("&#x2f;", "/")
        .replace("&#47;", "/")
}

fn attribute_value(tag: &str, wanted: &str) -> Option<String> {
    let bytes = tag.as_bytes();
    let mut index = 5;

    while index < bytes.len() {
        while index < bytes.len() && (bytes[index].is_ascii_whitespace() || bytes[index] == b'/') {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] == b'>' {
            break;
        }

        let key_start = index;
        while index < bytes.len()
            && !bytes[index].is_ascii_whitespace()
            && bytes[index] != b'='
            && bytes[index] != b'>'
            && bytes[index] != b'/'
        {
            index += 1;
        }
        if key_start == index {
            index += 1;
            continue;
        }
        let key = &tag[key_start..index];

        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] != b'=' {
            continue;
        }
        index += 1;
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }

        let value = if bytes[index] == b'"' || bytes[index] == b'\'' {
            let quote = bytes[index];
            index += 1;
            let value_start = index;
            while index < bytes.len() && bytes[index] != quote {
                index += 1;
            }
            let value = &tag[value_start..index];
            if index < bytes.len() {
                index += 1;
            }
            value
        } else {
            let value_start = index;
            while index < bytes.len()
                && !bytes[index].is_ascii_whitespace()
                && bytes[index] != b'>'
            {
                index += 1;
            }
            &tag[value_start..index]
        };

        if key.eq_ignore_ascii_case(wanted) {
            return Some(html_unescape(value));
        }
    }

    None
}

fn meta_content(html: &str, wanted: &str) -> Option<String> {
    let lowered = html.to_ascii_lowercase();
    let mut offset = 0;

    while let Some(relative_start) = lowered[offset..].find("<meta") {
        let start = offset + relative_start;
        let relative_end = lowered[start..].find('>')?;
        let end = start + relative_end + 1;
        let tag = &html[start..end];

        let property = attribute_value(tag, "property")
            .or_else(|| attribute_value(tag, "name"));
        if property
            .as_deref()
            .is_some_and(|value| value.eq_ignore_ascii_case(wanted))
        {
            return attribute_value(tag, "content");
        }

        offset = end;
    }

    None
}

fn extract_public_video_url(html: &str) -> Option<String> {
    for property in ["og:video:secure_url", "og:video", "og:video:url"] {
        let Some(candidate) = meta_content(html, property) else {
            continue;
        };
        let normalized = if candidate.starts_with("//") {
            format!("https:{candidate}")
        } else {
            candidate
        };
        if is_instagram_media_url(&normalized) {
            return Some(normalized);
        }
    }
    None
}

async fn collect_limited(response: Response, limit: usize) -> Result<Vec<u8>, Box<dyn Error>> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(invalid_data("Instagram page exceeds the HTML size limit").into());
    }

    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(invalid_data("Instagram page exceeds the HTML size limit").into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn save_video_response(
    response: Response,
    output_path: &Path,
) -> Result<u64, Box<dyn Error>> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_VIDEO_BYTES)
    {
        return Err(invalid_data("Instagram video exceeds the 512 MiB limit").into());
    }

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !content_type.starts_with("video/mp4")
        && !content_type.starts_with("application/octet-stream")
    {
        return Err(invalid_data(format!(
            "Instagram CDN returned an unsupported media type: {}",
            if content_type.is_empty() { "unknown" } else { &content_type }
        ))
        .into());
    }

    if let Some(parent) = output_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).await?;
        }
    }

    let temporary_path = PathBuf::from(format!("{}.part", output_path.to_string_lossy()));
    let result = async {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary_path)
            .await?;
        let mut stream = response.bytes_stream();
        let mut total = 0_u64;

        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            total = total
                .checked_add(chunk.len() as u64)
                .ok_or_else(|| invalid_data("Instagram video size overflow"))?;
            if total > MAX_VIDEO_BYTES {
                return Err(invalid_data("Instagram video exceeds the 512 MiB limit").into());
            }
            file.write_all(&chunk).await?;
        }

        if total == 0 {
            return Err(invalid_data("Instagram CDN returned an empty video").into());
        }
        file.flush().await?;
        file.sync_all().await?;
        drop(file);
        fs::rename(&temporary_path, output_path).await?;
        Ok::<u64, Box<dyn Error>>(total)
    }
    .await;

    if result.is_err() {
        let _ = fs::remove_file(&temporary_path).await;
    }
    result
}

fn build_client() -> Result<Client, Box<dyn Error>> {
    Ok(Client::builder()
        .emulation(Emulation::Chrome149)
        .redirect(Policy::limited(10))
        .build()?)
}

async fn fetch_public_video_url(
    client: &Client,
    page_url: &str,
) -> Result<String, Box<dyn Error>> {
    if !is_instagram_page_url(page_url) {
        return Err(invalid_data("Only HTTPS Instagram post and reel URLs are accepted").into());
    }

    let page_response = client
        .get(page_url)
        .header("accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
        .header("accept-language", "pt-BR,pt;q=0.9,en;q=0.8")
        .timeout(Duration::from_secs(30))
        .send()
        .await?;

    if !page_response.status().is_success() {
        return Err(invalid_data(format!(
            "Instagram page returned HTTP {}",
            page_response.status()
        ))
        .into());
    }

    let final_page_url = page_response.uri().to_string();
    if !is_instagram_page_url(&final_page_url) {
        return Err(invalid_data("Instagram redirected the page outside its own domain").into());
    }

    let html = collect_limited(page_response, MAX_PAGE_BYTES).await?;
    let html = String::from_utf8_lossy(&html);
    extract_public_video_url(&html).ok_or_else(|| {
        invalid_data(
            "Instagram did not expose public video metadata; the post may require login or use an unsupported page format",
        )
        .into()
    })
}

pub async fn resolve_public_video_url(page_url: &str) -> Result<String, Box<dyn Error>> {
    let client = build_client()?;
    fetch_public_video_url(&client, page_url).await
}

pub async fn download_public_video(
    page_url: &str,
    output_path: &Path,
) -> Result<u64, Box<dyn Error>> {
    let client = build_client()?;
    let media_url = fetch_public_video_url(&client, page_url).await?;

    let media_response = client
        .get(&media_url)
        .header("referer", "https://www.instagram.com/")
        .header("accept", "video/mp4,application/octet-stream;q=0.9,*/*;q=0.8")
        .timeout(Duration::from_secs(180))
        .send()
        .await?;

    if !media_response.status().is_success() {
        return Err(invalid_data(format!(
            "Instagram media CDN returned HTTP {}",
            media_response.status()
        ))
        .into());
    }

    let final_media_url = media_response.uri().to_string();
    if !is_instagram_media_url(&final_media_url) {
        return Err(invalid_data("Instagram media redirected outside the allowed CDN domains").into());
    }

    save_video_response(media_response, output_path).await
}

#[cfg(test)]
mod tests {
    use super::{
        extract_public_video_url, is_instagram_media_url, is_instagram_page_url,
    };

    #[test]
    fn accepts_instagram_post_and_short_link_hosts() {
        assert!(is_instagram_page_url("https://www.instagram.com/reel/ABC123/"));
        assert!(is_instagram_page_url("https://instagr.am/p/ABC123/"));
    }

    #[test]
    fn rejects_non_instagram_page_hosts() {
        assert!(!is_instagram_page_url("https://instagram.com.example.org/reel/ABC123/"));
        assert!(!is_instagram_page_url("http://www.instagram.com/reel/ABC123/"));
    }

    #[test]
    fn only_accepts_instagram_cdn_hosts() {
        assert!(is_instagram_media_url("https://scontent.cdninstagram.com/video.mp4"));
        assert!(is_instagram_media_url("https://scontent-lga3-2.xx.fbcdn.net/video.mp4"));
        assert!(!is_instagram_media_url("https://cdninstagram.com.example.org/video.mp4"));
    }

    #[test]
    fn extracts_public_video_metadata_and_decodes_html_entities() {
        let html = r#"<html><head><meta content="https://scontent.cdninstagram.com/video.mp4?token=a&amp;quality=high" property="og:video:secure_url"></head></html>"#;
        assert_eq!(
            extract_public_video_url(html).as_deref(),
            Some("https://scontent.cdninstagram.com/video.mp4?token=a&quality=high")
        );
    }

    #[test]
    fn reads_uppercase_meta_tags_and_tries_the_next_open_graph_field() {
        let html = r#"<META PROPERTY="og:video:secure_url" CONTENT="https://example.org/no.mp4"><META CONTENT="https://scontent.cdninstagram.com/video.mp4" PROPERTY="og:video">"#;
        assert_eq!(
            extract_public_video_url(html).as_deref(),
            Some("https://scontent.cdninstagram.com/video.mp4")
        );
    }

    #[test]
    fn ignores_untrusted_video_urls() {
        let html = r#"<meta property="og:video" content="https://example.org/video.mp4">"#;
        assert_eq!(extract_public_video_url(html), None);
    }
}
