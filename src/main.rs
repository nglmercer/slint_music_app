slint::include_modules!();

mod app;
mod cover_art;
mod domain;
mod image_loader;
mod library;
mod player_state;
mod playlist;
mod scanner;
mod settings;
mod shuffle;
mod storage;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    app::run()
}
