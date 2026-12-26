use std::error::Error;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let url = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "https://example.com".to_string());

    let client = wreq::Client::builder().build()?;
    let response = client.get(&url).send().await?;
    let status = response.status();
    let body = response.bytes().await?;

    println!("status={status}");
    println!("body_bytes={}", body.len());
    Ok(())
}
