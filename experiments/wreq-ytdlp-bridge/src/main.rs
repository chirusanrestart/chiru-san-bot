use std::{env, error::Error, io::Write};

use tokio::net::TcpListener;

use chiru_wreq_bridge::{AppState, app};

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    let token = env::var("CHIRU_WREQ_TOKEN")
        .map_err(|_| "CHIRU_WREQ_TOKEN must be set by the Python wrapper")?;
    if token.len() < 32 {
        return Err("CHIRU_WREQ_TOKEN must contain at least 32 characters".into());
    }

    let state = AppState::new(token)?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let port = listener.local_addr()?.port();
    println!("READY {port}");
    std::io::stdout().flush()?;

    axum::serve(listener, app(state)).await?;
    Ok(())
}
