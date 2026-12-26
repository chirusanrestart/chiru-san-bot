mod instagram;

use std::{error::Error, io, path::PathBuf};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();

    if args.first().map(String::as_str) == Some("instagram-resolve") {
        if args.len() != 2 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Usage: chiru-http-probe instagram-resolve INSTAGRAM_URL",
            )
            .into());
        }

        let media_url = instagram::resolve_public_video_url(&args[1]).await?;
        println!("media_url={media_url}");
        return Ok(());
    }

    if args.first().map(String::as_str) == Some("instagram-download") {
        if args.len() != 3 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Usage: chiru-http-probe instagram-download INSTAGRAM_URL OUTPUT.mp4",
            )
            .into());
        }

        let output = PathBuf::from(&args[2]);
        let bytes = instagram::download_public_video(&args[1], &output).await?;
        println!("source=instagram-wreq");
        println!("bytes={bytes}");
        return Ok(());
    }

    let url = args
        .first()
        .cloned()
        .unwrap_or_else(|| "https://example.com".to_string());

    let client = wreq::Client::builder().build()?;
    let response = client.get(&url).send().await?;
    let status = response.status();
    let body = response.bytes().await?;

    println!("status={status}");
    println!("body_bytes={}", body.len());
    Ok(())
}
