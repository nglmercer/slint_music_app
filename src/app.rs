use crate::domain::{RepeatMode, Song};
use crate::image_loader::{empty_image, load_image_from_file, to_slint_image};
use crate::player_state::{
    DEFAULT_PERSISTED_PLAYER_STATE, PersistedPlayerState, normalize_persisted_player_state,
};
use crate::playlist::{PlaybackError, PlaybackEvent, PlaylistManager};
use crate::library::{LibraryIndex, normalize_library, suggested_music_folders};
use crate::scanner::{ScanReport, repair_stored_songs, scan_folders};
use crate::settings::{
    Accent, AppSettings, Language, apply_accent_theme, normalize_app_settings,
    prepare_translation_locale,
};
use crate::storage::{JsonStorage, legacy_data_directory};
use crate::{
    Accent as UiAccent, AppError as UiAppError, AppState, AppView, Language as UiLanguage,
    LibraryFolder as UiLibraryFolder, MainWindow, PlayerState, RepeatMode as UiRepeatMode,
    ScanState as UiScanState, Song as UiSong, Theme,
};
use slint::{ComponentHandle, Global, Model, ModelRc, SharedString, Timer, TimerMode, VecModel};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const PLAYER_STATE_KEY: &str = "player_state";
const APP_SETTINGS_KEY: &str = "app_settings";
const SONGS_KEY: &str = "songs";
const LIBRARY_KEY: &str = "library";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);
const PLAYER_STATE_SAVE_INTERVAL: Duration = Duration::from_secs(5);

enum BackgroundMessage {
    FolderSelected(Option<PathBuf>),
    ScanProgress(usize),
    /// One completed pass over every watched folder. Adding a folder and
    /// refreshing share this path so there is a single place that decides
    /// which tracks appear and which disappear.
    RefreshFinished(Box<ScanReport>),
}

#[derive(Clone)]
struct AppController {
    storage: JsonStorage,
    playlist: Rc<RefCell<PlaylistManager>>,
    settings: Rc<RefCell<AppSettings>>,
    library: Rc<RefCell<LibraryIndex>>,
    messages: Rc<RefCell<Receiver<BackgroundMessage>>>,
    message_sender: Sender<BackgroundMessage>,
    art_generation: Arc<AtomicU64>,
}

pub fn run() -> Result<(), Box<dyn std::error::Error>> {
    let storage = JsonStorage::application()?;
    let legacy_directory = legacy_data_directory()?;
    storage.migrate_from(&legacy_directory)?;

    let raw_settings = storage.get::<serde_json::Value>(APP_SETTINGS_KEY)?;
    let settings = normalize_app_settings(raw_settings.as_ref());
    prepare_translation_locale(settings.language_value());
    init_translations();

    let cache_dir = storage.directory().join("covers");
    let raw_songs = storage.get::<serde_json::Value>(SONGS_KEY)?;
    let (songs, songs_changed) = repair_stored_songs(raw_songs.as_ref(), &cache_dir);
    if songs_changed
        || raw_songs.is_some() && raw_songs.as_ref().is_some_and(|value| !value.is_array())
    {
        storage.set(SONGS_KEY, &songs)?;
    }
    crate::cover_art::cleanup_cover_art_cache(&cache_dir, &songs)?;

    let library = normalize_library(storage.get::<serde_json::Value>(LIBRARY_KEY)?.as_ref());

    let raw_player_state = storage.get::<serde_json::Value>(PLAYER_STATE_KEY)?;
    let restored = normalize_persisted_player_state(raw_player_state.as_ref(), songs.len());

    let window = MainWindow::new()?;
    let (message_sender, message_receiver) = mpsc::channel();
    let controller = AppController {
        storage: storage.clone(),
        playlist: Rc::new(RefCell::new(PlaylistManager::new(restored.volume))),
        settings: Rc::new(RefCell::new(settings.clone())),
        library: Rc::new(RefCell::new(library)),
        messages: Rc::new(RefCell::new(message_receiver)),
        message_sender,
        art_generation: Arc::new(AtomicU64::new(0)),
    };

    controller.playlist.borrow_mut().replace_songs(songs);
    initialize_player_state(&window, &restored);
    initialize_app_state(&window, &settings);
    apply_accent_theme(&Theme::get(&window), settings.accent_value());

    {
        let mut playlist = controller.playlist.borrow_mut();
        playlist.set_index(restored.current_index);
        playlist.set_shuffle(restored.shuffle);
        playlist.set_repeat_mode(restored.repeat_mode.as_domain());
        playlist.set_volume(if restored.is_muted {
            0.0
        } else {
            restored.volume
        });
    }

    refresh_playlist_ui(&controller, &window, true);
    refresh_library_ui(&controller, &window);
    setup_callbacks(&controller, &window);
    let progress_timer = setup_progress_timer(&controller, &window);

    // Auto-discovery on launch: watched folders are re-walked in the
    // background so files added or deleted since the last run are picked up
    // without the user doing anything. Unchanged files are matched on size and
    // mtime, so this costs a stat per track rather than a full decode.
    if controller.library.borrow().folders.is_empty() {
        offer_music_sources(&controller, &window);
    } else {
        start_refresh(&controller, &window);
    }

    window.run()?;
    progress_timer.stop();
    persist_player_state(&controller, &window);
    Ok(())
}

fn init_translations() {
    let executable_directory = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(Path::to_path_buf));
    let translation_directory = executable_directory
        .map(|path| path.join("translations"))
        .filter(|path| path.is_dir())
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("translations"));
    slint::private_unstable_api::init_translations("slint_music_app", translation_directory);
}

fn initialize_player_state(window: &MainWindow, restored: &PersistedPlayerState) {
    let state = PlayerState::get(window);
    state.set_is_playing(false);
    state.set_is_shuffle(restored.shuffle);
    state.set_repeat_mode(to_ui_repeat(restored.repeat_mode.as_domain()));
    state.set_current_index(restored.current_index as i32);
    state.set_current_title(SharedString::default());
    state.set_current_artist(SharedString::default());
    state.set_current_album(SharedString::default());
    state.set_current_duration(0);
    state.set_current_cover_image(empty_image());
    state.set_progress(0.0);
    state.set_current_time(restored.current_time.min(i32::MAX as u64) as i32);
    state.set_volume(restored.volume);
    state.set_is_muted(restored.is_muted);
    state.set_playlist(ModelRc::new(VecModel::from(Vec::<UiSong>::new())));
}

fn initialize_app_state(window: &MainWindow, settings: &AppSettings) {
    let state = AppState::get(window);
    state.set_current_view(AppView::Player);
    state.set_search_query(SharedString::default());
    state.set_search_results(ModelRc::new(VecModel::from(Vec::<UiSong>::new())));
    state.set_search_loading(false);
    state.set_error_code(UiAppError::None);
    state.set_is_scanning(false);
    state.set_scan_state(UiScanState::Idle);
    state.set_scanned_track_count(0);
    state.set_accent(to_ui_accent(settings.accent_value()));
    state.set_language(to_ui_language(settings.language_value()));
    state.set_library_folders(ModelRc::new(VecModel::from(Vec::<UiLibraryFolder>::new())));
    state.set_suggested_folders(ModelRc::new(VecModel::from(Vec::<UiLibraryFolder>::new())));
    state.set_show_music_sources(false);
    state.set_show_scan_summary(false);
    state.set_last_added_count(0);
    state.set_last_removed_count(0);
}

/// Push the watched-folder list to the UI, with the per-folder track counts
/// derived from the tracks currently in the playlist.
fn refresh_library_ui(controller: &AppController, window: &MainWindow) {
    let songs = controller.playlist.borrow().songs().to_vec();
    let library = controller.library.borrow();
    let folders = library
        .folders
        .iter()
        .map(|folder| {
            let root = Path::new(&folder.path);
            let track_count = songs
                .iter()
                .filter(|song| Path::new(&song.path).starts_with(root))
                .count();
            UiLibraryFolder {
                path: folder.path.as_str().into(),
                name: root
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(folder.path.as_str())
                    .into(),
                track_count: track_count.min(i32::MAX as usize) as i32,
                missing: !root.is_dir(),
            }
        })
        .collect::<Vec<_>>();
    AppState::get(window).set_library_folders(ModelRc::new(VecModel::from(folders)));
}

/// First-run prompt. Only shown when there is genuinely nothing to play and
/// the user has not already dismissed it.
fn offer_music_sources(controller: &AppController, window: &MainWindow) {
    if controller.library.borrow().onboarding_dismissed
        || !controller.playlist.borrow().is_empty()
    {
        return;
    }

    let suggestions = suggested_music_folders()
        .into_iter()
        .map(|path| UiLibraryFolder {
            name: path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .into(),
            path: path.to_string_lossy().as_ref().into(),
            // Not scanned yet, and always present — the probe only returns
            // folders it just read.
            track_count: 0,
            missing: false,
        })
        .collect::<Vec<_>>();
    let state = AppState::get(window);
    state.set_suggested_folders(ModelRc::new(VecModel::from(suggestions)));
    state.set_show_music_sources(true);
}

fn refresh_playlist_ui(controller: &AppController, window: &MainWindow, preserve_time: bool) {
    let songs = controller.playlist.borrow().songs().to_vec();
    let ui_songs = songs
        .iter()
        .enumerate()
        .map(|(index, song)| ui_song(song, index))
        .collect::<Vec<_>>();
    PlayerState::get(window).set_playlist(ModelRc::new(VecModel::from(ui_songs)));

    update_search_results(window, &songs);
    update_current_track_ui(controller, window, preserve_time);

    let generation = controller.art_generation.fetch_add(1, Ordering::AcqRel) + 1;
    request_playlist_art(
        window,
        controller.art_generation.clone(),
        songs.clone(),
        generation,
    );
    request_current_art(controller, window, generation);
}

fn update_current_track_ui(controller: &AppController, window: &MainWindow, preserve_time: bool) {
    let (index, song) = {
        let playlist = controller.playlist.borrow();
        (playlist.current_index(), playlist.current_song().cloned())
    };
    let state = PlayerState::get(window);
    let previous_time = state.get_current_time().max(0) as u64;

    state.set_current_index(index as i32);
    state.set_current_cover_image(empty_image());
    if let Some(song) = song {
        state.set_current_title(SharedString::from(song.title.as_str()));
        state.set_current_artist(SharedString::from(song.artist.as_str()));
        state.set_current_album(SharedString::from(song.album.as_str()));
        let duration = song.duration.min(i32::MAX as u64) as i32;
        state.set_current_duration(duration);
        let current_time = if preserve_time {
            previous_time.min(song.duration)
        } else {
            0
        };
        state.set_current_time(current_time.min(i32::MAX as u64) as i32);
        state.set_progress(if song.duration > 0 {
            current_time as f32 / song.duration as f32
        } else {
            0.0
        });
    } else {
        state.set_current_title(SharedString::default());
        state.set_current_artist(SharedString::default());
        state.set_current_album(SharedString::default());
        state.set_current_duration(0);
        state.set_current_time(0);
        state.set_progress(0.0);
    }
}

fn update_search_results(window: &MainWindow, songs: &[Song]) {
    let app_state = AppState::get(window);
    let query = app_state
        .get_search_query()
        .to_string()
        .trim()
        .to_lowercase();
    if query.is_empty() {
        app_state.set_search_results(ModelRc::new(VecModel::from(Vec::<UiSong>::new())));
        return;
    }

    let results = songs
        .iter()
        .enumerate()
        .filter(|(_, song)| {
            [
                song.title.as_str(),
                song.artist.as_str(),
                song.album.as_str(),
            ]
            .iter()
            .any(|field| field.to_lowercase().contains(&query))
        })
        .map(|(index, song)| ui_song(song, index))
        .collect::<Vec<_>>();
    app_state.set_search_results(ModelRc::new(VecModel::from(results)));
}

fn request_playlist_art(
    window: &MainWindow,
    generation_source: Arc<AtomicU64>,
    songs: Vec<Song>,
    generation: u64,
) {
    let weak_window = window.as_weak();
    for (index, song) in songs.into_iter().enumerate() {
        let Some(path) = song.cover_art_path.clone() else {
            continue;
        };
        let weak_window = weak_window.clone();
        let generation_source = generation_source.clone();
        thread::spawn(move || {
            let image = load_image_from_file(Path::new(&path), 64).ok().flatten();
            let Some(image) = image else {
                return;
            };
            let _ = slint::invoke_from_event_loop(move || {
                if generation_source.load(Ordering::Acquire) != generation {
                    return;
                }
                let Some(window) = weak_window.upgrade() else {
                    return;
                };
                let state = PlayerState::get(&window);
                let model = state.get_playlist();
                if index >= model.row_count() {
                    return;
                }
                let mut row = ui_song(&song, index);
                row.cover_image = to_slint_image(&image);
                model.set_row_data(index, row);
            });
        });
    }
}

fn request_current_art(controller: &AppController, window: &MainWindow, generation: u64) {
    let (index, path) = {
        let playlist = controller.playlist.borrow();
        (
            playlist.current_index(),
            playlist
                .current_song()
                .and_then(|song| song.cover_art_path.clone()),
        )
    };
    let Some(path) = path else {
        return;
    };

    let weak_window = window.as_weak();
    let generation_source = controller.art_generation.clone();
    thread::spawn(move || {
        let image = load_image_from_file(Path::new(&path), 320).ok().flatten();
        let Some(image) = image else {
            return;
        };
        let _ = slint::invoke_from_event_loop(move || {
            if generation_source.load(Ordering::Acquire) != generation {
                return;
            }
            let Some(window) = weak_window.upgrade() else {
                return;
            };
            let state = PlayerState::get(&window);
            if state.get_current_index() == index.min(i32::MAX as usize) as i32 {
                state.set_current_cover_image(to_slint_image(&image));
            }
        });
    });
}

fn ui_song(song: &Song, index: usize) -> UiSong {
    UiSong {
        index: index.min(i32::MAX as usize) as i32,
        title: SharedString::from(song.title.as_str()),
        artist: SharedString::from(song.artist.as_str()),
        album: SharedString::from(song.album.as_str()),
        duration: song.duration.min(i32::MAX as u64) as i32,
        cover_image: empty_image(),
    }
}

fn setup_callbacks(controller: &AppController, window: &MainWindow) {
    setup_player_callbacks(controller, window);
    setup_app_callbacks(controller, window);
}

fn setup_player_callbacks(controller: &AppController, window: &MainWindow) {
    let state = PlayerState::get(window);

    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_pause(move || {
            if let Some(window) = weak_window.upgrade() {
                controller.playlist.borrow_mut().pause();
                PlayerState::get(&window).set_is_playing(false);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_play(move || {
            if let Some(window) = weak_window.upgrade() {
                start_playback(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_toggle_play(move || {
            if let Some(window) = weak_window.upgrade() {
                if PlayerState::get(&window).get_is_playing() {
                    controller.playlist.borrow_mut().pause();
                    PlayerState::get(&window).set_is_playing(false);
                    persist_player_state(&controller, &window);
                } else {
                    start_playback(&controller, &window);
                }
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_next_track(move || {
            if let Some(window) = weak_window.upgrade() {
                let result = controller.playlist.borrow_mut().next_track();
                match result {
                    Ok(events) => {
                        apply_playback_events(&controller, &window, events);
                        persist_player_state(&controller, &window);
                    }
                    Err(error) => {
                        update_current_track_ui(&controller, &window, false);
                        report_playback_error(&window, error);
                    }
                }
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_previous_track(move || {
            if let Some(window) = weak_window.upgrade() {
                let result = controller.playlist.borrow_mut().previous_track();
                match result {
                    Ok(events) => {
                        apply_playback_events(&controller, &window, events);
                        persist_player_state(&controller, &window);
                    }
                    Err(error) => {
                        update_current_track_ui(&controller, &window, false);
                        report_playback_error(&window, error);
                    }
                }
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_seek(move |position| {
            if let Some(window) = weak_window.upgrade() {
                if let Err(error) = controller.playlist.borrow().seek_fraction(position) {
                    report_playback_error(&window, error);
                    return;
                }
                let state = PlayerState::get(&window);
                let duration = state.get_current_duration().max(0) as f32;
                let normalized = position.clamp(0.0, 1.0);
                state.set_progress(normalized);
                state.set_current_time((duration * normalized).round() as i32);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_set_volume(move |volume| {
            if let Some(window) = weak_window.upgrade() {
                if !volume.is_finite() {
                    return;
                }
                let volume = volume.clamp(0.0, 1.0);
                controller.playlist.borrow_mut().set_volume(volume);
                let state = PlayerState::get(&window);
                state.set_volume(volume);
                state.set_is_muted(false);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_toggle_mute(move || {
            if let Some(window) = weak_window.upgrade() {
                let state = PlayerState::get(&window);
                let is_muted = !state.get_is_muted();
                state.set_is_muted(is_muted);
                let volume = if is_muted { 0.0 } else { state.get_volume() };
                controller.playlist.borrow_mut().set_volume(volume);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_toggle_shuffle(move || {
            if let Some(window) = weak_window.upgrade() {
                let state = PlayerState::get(&window);
                let enabled = !state.get_is_shuffle();
                state.set_is_shuffle(enabled);
                controller.playlist.borrow_mut().set_shuffle(enabled);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_toggle_repeat(move || {
            if let Some(window) = weak_window.upgrade() {
                let state = PlayerState::get(&window);
                let mode = match state.get_repeat_mode() {
                    UiRepeatMode::Off => RepeatMode::One,
                    UiRepeatMode::One => RepeatMode::All,
                    UiRepeatMode::All => RepeatMode::Off,
                };
                state.set_repeat_mode(to_ui_repeat(mode));
                controller.playlist.borrow_mut().set_repeat_mode(mode);
                persist_player_state(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_select_track(move |index| {
            if let Some(window) = weak_window.upgrade() {
                if index < 0 {
                    return;
                }
                let result = controller
                    .playlist
                    .borrow_mut()
                    .select_track(index as usize);
                match result {
                    Ok(events) => {
                        apply_playback_events(&controller, &window, events);
                        persist_player_state(&controller, &window);
                    }
                    Err(error) => {
                        update_current_track_ui(&controller, &window, false);
                        set_app_error(&window, UiAppError::Select);
                        eprintln!("Unable to select track: {error}");
                    }
                }
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_remove_track(move |index| {
            if let Some(window) = weak_window.upgrade() {
                if index < 0 {
                    return;
                }
                remove_track(&controller, &window, index as usize);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_add_song(move |title| {
            if let Some(window) = weak_window.upgrade() {
                open_folder_picker(&controller, &window, title.to_string());
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_clear_playlist(move || {
            if let Some(window) = weak_window.upgrade() {
                clear_playlist(&controller, &window);
            }
        });
    }
}

fn setup_app_callbacks(controller: &AppController, window: &MainWindow) {
    let state = AppState::get(window);

    {
        let weak_window = window.as_weak();
        state.on_change_view(move |view| {
            if let Some(window) = weak_window.upgrade() {
                AppState::get(&window).set_current_view(view);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_search(move |query| {
            if let Some(window) = weak_window.upgrade() {
                let state = AppState::get(&window);
                state.set_search_query(query.clone());
                let songs = controller.playlist.borrow().songs().to_vec();
                update_search_results(&window, &songs);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_accent_changed(move |value| {
            if let Some(window) = weak_window.upgrade() {
                let accent = match value.as_str() {
                    "pink" => Accent::Pink,
                    "green" => Accent::Green,
                    _ => Accent::Purple,
                };
                controller.settings.borrow_mut().accent = accent.as_str().to_string();
                AppState::get(&window).set_accent(to_ui_accent(accent));
                apply_accent_theme(&Theme::get(&window), accent);
                persist_settings(&controller);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_language_changed(move |value| {
            if let Some(window) = weak_window.upgrade() {
                let language = match value.as_str() {
                    "en" => Language::En,
                    "es" => Language::Es,
                    _ => Language::System,
                };
                controller.settings.borrow_mut().language = language.as_str().to_string();
                AppState::get(&window).set_language(to_ui_language(language));
                prepare_translation_locale(language);
                init_translations();
                persist_settings(&controller);
            }
        });
    }
    {
        let weak_window = window.as_weak();
        state.on_dismiss_error(move || {
            if let Some(window) = weak_window.upgrade() {
                AppState::get(&window).set_error_code(UiAppError::None);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_refresh_library(move || {
            if let Some(window) = weak_window.upgrade() {
                start_refresh(&controller, &window);
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        // An empty path means "let me browse": the first-run prompt sends a
        // real path, the Settings button sends nothing.
        state.on_add_folder_path(move |path| {
            if let Some(window) = weak_window.upgrade() {
                if path.is_empty() {
                    open_folder_picker(&controller, &window, "Select a Folder".to_string());
                } else {
                    add_library_folder(&controller, &window, PathBuf::from(path.as_str()));
                }
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_remove_folder(move |path| {
            if let Some(window) = weak_window.upgrade() {
                remove_library_folder(&controller, &window, Path::new(path.as_str()));
            }
        });
    }
    {
        let controller = controller.clone();
        let weak_window = window.as_weak();
        state.on_dismiss_music_sources(move || {
            if let Some(window) = weak_window.upgrade() {
                controller.library.borrow_mut().onboarding_dismissed = true;
                persist_library(&controller, &window);
                AppState::get(&window).set_show_music_sources(false);
            }
        });
    }
    {
        let weak_window = window.as_weak();
        state.on_dismiss_scan_summary(move || {
            if let Some(window) = weak_window.upgrade() {
                AppState::get(&window).set_show_scan_summary(false);
            }
        });
    }
}

fn setup_progress_timer(controller: &AppController, window: &MainWindow) -> Timer {
    let timer = Timer::default();
    let weak_window = window.as_weak();
    let controller = controller.clone();
    let last_persisted = Rc::new(Cell::new(Instant::now()));
    let last_persisted_for_timer = last_persisted.clone();
    timer.start(TimerMode::Repeated, PROGRESS_INTERVAL, move || {
        drain_background_messages(&controller, &weak_window);
        let Some(window) = weak_window.upgrade() else {
            return;
        };

        let events = controller.playlist.borrow_mut().poll();
        match events {
            Ok(events) => apply_playback_events(&controller, &window, events),
            Err(error) => {
                update_current_track_ui(&controller, &window, false);
                report_playback_error(&window, error);
            }
        }

        let snapshot = controller.playlist.borrow().snapshot();
        let state = PlayerState::get(&window);
        state.set_is_playing(snapshot.is_playing);
        if snapshot.duration > Duration::ZERO {
            state.set_current_time(snapshot.current_time.as_secs().min(i32::MAX as u64) as i32);
            state.set_progress(snapshot.progress);
        } else if controller.playlist.borrow().has_loaded_track() {
            state.set_current_time(0);
            state.set_progress(0.0);
        }
        if !state.get_is_muted() {
            state.set_volume(snapshot.volume.clamp(0.0, 1.0));
        }

        if last_persisted_for_timer.get().elapsed() >= PLAYER_STATE_SAVE_INTERVAL {
            last_persisted_for_timer.set(Instant::now());
            persist_player_state(&controller, &window);
        }
    });
    timer
}

fn drain_background_messages(controller: &AppController, weak_window: &slint::Weak<MainWindow>) {
    loop {
        let message = match controller.messages.borrow().try_recv() {
            Ok(message) => message,
            Err(TryRecvError::Empty | TryRecvError::Disconnected) => break,
        };
        let Some(window) = weak_window.upgrade() else {
            break;
        };
        match message {
            BackgroundMessage::FolderSelected(path) => {
                if let Some(path) = path {
                    add_library_folder(controller, &window, path);
                } else {
                    let app_state = AppState::get(&window);
                    app_state.set_scan_state(UiScanState::Idle);
                    app_state.set_is_scanning(false);
                }
            }
            BackgroundMessage::ScanProgress(count) => {
                AppState::get(&window).set_scanned_track_count(count.min(i32::MAX as usize) as i32);
            }
            BackgroundMessage::RefreshFinished(report) => {
                finish_refresh(controller, &window, *report)
            }
        }
    }
}

fn open_folder_picker(controller: &AppController, window: &MainWindow, title: String) {
    if AppState::get(window).get_is_scanning() {
        return;
    }
    let app_state = AppState::get(window);
    app_state.set_scan_state(UiScanState::Selecting);
    let sender = controller.message_sender.clone();
    thread::spawn(move || {
        let path = rfd::FileDialog::new().set_title(title).pick_folder();
        let _ = sender.send(BackgroundMessage::FolderSelected(path));
    });
}

/// Register a folder and immediately reconcile the whole library against disk.
/// Routing new folders through the same refresh as the startup pass keeps one
/// definition of what the library contains.
fn add_library_folder(controller: &AppController, window: &MainWindow, folder: PathBuf) {
    let folder = std::fs::canonicalize(&folder).unwrap_or(folder);
    let added = controller
        .library
        .borrow_mut()
        .add(&folder, current_timestamp());
    if added {
        persist_library(controller, window);
    }

    let state = AppState::get(window);
    state.set_show_music_sources(false);
    refresh_library_ui(controller, window);
    start_refresh(controller, window);
}

fn remove_library_folder(controller: &AppController, window: &MainWindow, folder: &Path) {
    controller.library.borrow_mut().remove(folder);
    persist_library(controller, window);

    // Drop the tracks that came from that folder; everything else stays.
    let songs = controller
        .playlist
        .borrow()
        .songs()
        .iter()
        .filter(|song| !Path::new(&song.path).starts_with(folder))
        .cloned()
        .collect::<Vec<_>>();
    apply_library_songs(controller, window, songs);
    refresh_library_ui(controller, window);
}

/// Re-walk every watched folder on a worker thread.
fn start_refresh(controller: &AppController, window: &MainWindow) {
    let app_state = AppState::get(window);
    if app_state.get_is_scanning() {
        return;
    }

    let roots = controller.library.borrow().paths();
    if roots.is_empty() {
        return;
    }

    app_state.set_is_scanning(true);
    app_state.set_scan_state(UiScanState::Scanning);
    app_state.set_scanned_track_count(0);
    app_state.set_show_scan_summary(false);

    let known = controller
        .playlist
        .borrow()
        .songs()
        .iter()
        .map(|song| (song.path.clone(), song.clone()))
        .collect::<HashMap<_, _>>();

    let sender = controller.message_sender.clone();
    thread::spawn(move || {
        let report = scan_folders(&roots, &known, |count| {
            let _ = sender.send(BackgroundMessage::ScanProgress(count));
        });
        let _ = sender.send(BackgroundMessage::RefreshFinished(Box::new(report)));
    });
}

/// Merge a completed scan into the library, then persist and republish it.
///
/// The rules deciding which tracks survive a refresh live in `library`, where
/// they are unit-tested; this is the UI and persistence half.
fn finish_refresh(controller: &AppController, window: &MainWindow, report: ScanReport) {
    let ScanReport {
        songs: scanned,
        added,
        unreadable_roots,
        ..
    } = report;

    let previous = controller.playlist.borrow().songs().to_vec();
    let (merged, removed) = crate::library::merge_scan_results(
        previous,
        scanned,
        &controller.library.borrow(),
        &unreadable_roots,
    );

    let now = current_timestamp();
    {
        let mut library = controller.library.borrow_mut();
        for root in library.paths() {
            if !unreadable_roots.contains(&root) {
                library.mark_scanned(&root, now);
            }
        }
    }
    persist_library(controller, window);

    apply_library_songs(controller, window, merged);
    refresh_library_ui(controller, window);

    let state = AppState::get(window);
    state.set_scan_state(UiScanState::Completed);
    state.set_is_scanning(false);
    state.set_last_added_count(added.min(i32::MAX as usize) as i32);
    state.set_last_removed_count(removed.min(i32::MAX as usize) as i32);
    state.set_show_scan_summary(true);

    if !unreadable_roots.is_empty() {
        for root in &unreadable_roots {
            eprintln!(
                "Music folder is unavailable, keeping its tracks: {}",
                root.display()
            );
        }
    }
}

/// Commit a new track list: playlist, storage, cover cache and UI in one step.
fn apply_library_songs(controller: &AppController, window: &MainWindow, songs: Vec<Song>) {
    controller.playlist.borrow_mut().replace_songs(songs.clone());

    if let Err(error) = controller.storage.set(SONGS_KEY, &songs) {
        eprintln!("Unable to persist scanned songs: {error}");
        set_app_error(window, UiAppError::Folder);
    }
    let cache_dir = controller.storage.directory().join("covers");
    if let Err(error) = crate::cover_art::cleanup_cover_art_cache(&cache_dir, &songs) {
        eprintln!("Unable to clean cover art cache: {error}");
    }

    refresh_playlist_ui(controller, window, true);
    persist_player_state(controller, window);
}

fn persist_library(controller: &AppController, window: &MainWindow) {
    if let Err(error) = controller
        .storage
        .set(LIBRARY_KEY, &*controller.library.borrow())
    {
        eprintln!("Unable to persist music folders: {error}");
        set_app_error(window, UiAppError::Folder);
    }
}

fn start_playback(controller: &AppController, window: &MainWindow) {
    let state = PlayerState::get(window);
    if controller.playlist.borrow().is_empty() {
        state.set_is_playing(false);
        return;
    }
    let seek = if controller.playlist.borrow().has_loaded_track() {
        None
    } else {
        Some(state.get_current_time().max(0) as u64)
    };
    let result = controller.playlist.borrow_mut().resume(seek);
    match result {
        Ok(events) => {
            apply_playback_events(controller, window, events);
            state.set_is_playing(controller.playlist.borrow().is_playing());
            persist_player_state(controller, window);
        }
        Err(error) => report_playback_error(window, error),
    }
}

fn apply_playback_events(
    controller: &AppController,
    window: &MainWindow,
    events: Vec<PlaybackEvent>,
) {
    for event in events {
        match event {
            PlaybackEvent::TrackStarted(index) => {
                let current_index = controller.playlist.borrow().current_index();
                if current_index == index {
                    update_current_track_ui(controller, window, false);
                    PlayerState::get(window).set_is_playing(true);
                    let generation = controller.art_generation.fetch_add(1, Ordering::AcqRel) + 1;
                    request_current_art(controller, window, generation);
                }
            }
            PlaybackEvent::TrackEnded { index, reason } => {
                let state = PlayerState::get(window);
                if state.get_current_index() == index as i32 {
                    if reason == crate::domain::TrackEndReason::Completed {
                        state.set_current_time(0);
                        state.set_progress(0.0);
                    }
                    if reason == crate::domain::TrackEndReason::Stopped {
                        state.set_is_playing(false);
                    }
                }
            }
            PlaybackEvent::PlaylistEnded => {
                let state = PlayerState::get(window);
                state.set_is_playing(false);
                state.set_current_time(0);
                state.set_progress(0.0);
            }
        }
    }
}

fn remove_track(controller: &AppController, window: &MainWindow, index: usize) {
    let (previous_index, removed_current) = {
        let playlist = controller.playlist.borrow();
        (playlist.current_index(), index == playlist.current_index())
    };
    let removed = controller.playlist.borrow_mut().remove_track(index);
    if removed.is_none() {
        return;
    }
    let songs = controller.playlist.borrow().songs().to_vec();
    if let Err(error) = controller.storage.set(SONGS_KEY, &songs) {
        eprintln!("Unable to persist removed track: {error}");
        set_app_error(window, UiAppError::Remove);
    }
    if removed_current || previous_index != controller.playlist.borrow().current_index() {
        PlayerState::get(window).set_is_playing(false);
    }
    refresh_playlist_ui(controller, window, !removed_current);
    persist_player_state(controller, window);
}

fn clear_playlist(controller: &AppController, window: &MainWindow) {
    controller.playlist.borrow_mut().stop();
    controller.playlist.borrow_mut().replace_songs(Vec::new());
    if let Err(error) = controller.storage.set(SONGS_KEY, &Vec::<Song>::new()) {
        eprintln!("Unable to clear stored playlist: {error}");
        set_app_error(window, UiAppError::Clear);
    }
    let state = PlayerState::get(window);
    state.set_is_playing(false);
    state.set_is_shuffle(false);
    state.set_repeat_mode(UiRepeatMode::Off);
    controller.playlist.borrow_mut().set_shuffle(false);
    controller
        .playlist
        .borrow_mut()
        .set_repeat_mode(RepeatMode::Off);
    refresh_playlist_ui(controller, window, false);
    persist_player_state(controller, window);
}

fn persist_player_state(controller: &AppController, window: &MainWindow) {
    let state = PlayerState::get(window);
    let playlist = controller.playlist.borrow();
    let snapshot = playlist.snapshot();
    let state_time = state.get_current_time().max(0) as u64;
    let current_time = if playlist.has_loaded_track() {
        snapshot.current_time.as_secs()
    } else {
        state_time
    };
    let persisted = PersistedPlayerState {
        version: DEFAULT_PERSISTED_PLAYER_STATE.version,
        current_index: playlist.current_index(),
        current_time,
        volume: state.get_volume().clamp(0.0, 1.0),
        is_muted: state.get_is_muted(),
        shuffle: state.get_is_shuffle(),
        repeat_mode: crate::player_state::RepeatModeValue::from_domain(playlist.repeat_mode()),
        timestamp: current_timestamp(),
    };
    if let Err(error) = controller.storage.set(PLAYER_STATE_KEY, &persisted) {
        eprintln!("Unable to persist player state: {error}");
    }
}

fn persist_settings(controller: &AppController) {
    if let Err(error) = controller
        .storage
        .set(APP_SETTINGS_KEY, &*controller.settings.borrow())
    {
        eprintln!("Unable to persist app settings: {error}");
    }
}

fn report_playback_error(window: &MainWindow, error: PlaybackError) {
    eprintln!("Playback error: {error}");
    set_app_error(window, UiAppError::Playback);
    PlayerState::get(window).set_is_playing(false);
}

fn set_app_error(window: &MainWindow, error: UiAppError) {
    AppState::get(window).set_error_code(error);
}

fn to_ui_repeat(mode: RepeatMode) -> UiRepeatMode {
    match mode {
        RepeatMode::Off => UiRepeatMode::Off,
        RepeatMode::One => UiRepeatMode::One,
        RepeatMode::All => UiRepeatMode::All,
    }
}

fn to_ui_accent(accent: Accent) -> UiAccent {
    match accent {
        Accent::Purple => UiAccent::Purple,
        Accent::Pink => UiAccent::Pink,
        Accent::Green => UiAccent::Green,
    }
}

fn to_ui_language(language: Language) -> UiLanguage {
    match language {
        Language::System => UiLanguage::System,
        Language::En => UiLanguage::En,
        Language::Es => UiLanguage::Es,
    }
}

fn current_timestamp() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
