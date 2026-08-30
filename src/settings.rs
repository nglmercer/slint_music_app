use serde::Serialize;
use serde_json::Value;

pub const APP_SETTINGS_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Accent {
    #[default]
    Purple,
    Pink,
    Green,
}

impl Accent {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Purple => "purple",
            Self::Pink => "pink",
            Self::Green => "green",
        }
    }

    pub fn from_value(value: Option<&Value>) -> Self {
        match value.and_then(Value::as_str) {
            Some("pink") => Self::Pink,
            Some("green") => Self::Green,
            _ => Self::Purple,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Language {
    #[default]
    System,
    En,
    Es,
}

impl Language {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::En => "en",
            Self::Es => "es",
        }
    }

    pub fn from_value(value: Option<&Value>) -> Self {
        match value.and_then(Value::as_str) {
            Some("en") => Self::En,
            Some("es") => Self::Es,
            _ => Self::System,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AppSettings {
    pub version: u32,
    pub accent: String,
    pub language: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            version: APP_SETTINGS_VERSION,
            accent: Accent::default().as_str().to_string(),
            language: Language::default().as_str().to_string(),
        }
    }
}

impl AppSettings {
    pub fn accent_value(&self) -> Accent {
        match self.accent.as_str() {
            "pink" => Accent::Pink,
            "green" => Accent::Green,
            _ => Accent::Purple,
        }
    }

    pub fn language_value(&self) -> Language {
        match self.language.as_str() {
            "en" => Language::En,
            "es" => Language::Es,
            _ => Language::System,
        }
    }
}

pub fn normalize_app_settings(value: Option<&Value>) -> AppSettings {
    let record = value.and_then(Value::as_object);
    let accent = Accent::from_value(record.and_then(|value| value.get("accent")));
    let language = Language::from_value(record.and_then(|value| value.get("language")));

    AppSettings {
        version: APP_SETTINGS_VERSION,
        accent: accent.as_str().to_string(),
        language: language.as_str().to_string(),
    }
}

/// Set the locale before Slint creates components. Rust 2024 makes process
/// environment mutation explicitly unsafe because other threads may observe it.
/// Startup calls this before any worker is spawned; language changes are kept for
/// the next launch, matching the existing application behavior.
pub fn prepare_translation_locale(language: Language) {
    if language == Language::System {
        return;
    }

    let locale = language.as_str();
    // SAFETY: bootstrap calls this before starting the audio/scanner workers.
    unsafe {
        std::env::set_var("LANGUAGE", locale);
        std::env::set_var("LC_ALL", locale);
        std::env::set_var("LC_MESSAGES", locale);
        std::env::set_var("LANG", locale);
    }
}

pub fn apply_accent_theme(theme: &crate::Theme<'_>, accent: Accent) {
    let (base, hover, muted, focus) = match accent {
        Accent::Purple => ("6366f1", "4f46e5", "6366f140", "818cf8"),
        Accent::Pink => ("ec4899", "db2777", "ec489940", "f472b6"),
        Accent::Green => ("10b981", "059669", "10b98140", "34d399"),
    };

    theme.set_accent(parse_color(base));
    theme.set_accent_hover(parse_color(hover));
    theme.set_accent_muted(parse_color(muted));
    theme.set_focus_ring(parse_color(focus));
    theme.set_selection(parse_color(muted));
}

fn parse_color(hex: &str) -> slint::Color {
    let red = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
    let green = u8::from_str_radix(&hex[2..4], 16).unwrap_or(0);
    let blue = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
    let alpha = if hex.len() >= 8 {
        u8::from_str_radix(&hex[6..8], 16).unwrap_or(255)
    } else {
        255
    };
    slint::Color::from_argb_u8(alpha, red, green, blue)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_settings_use_versioned_defaults() {
        assert_eq!(normalize_app_settings(None), AppSettings::default());
        assert_eq!(
            normalize_app_settings(Some(&serde_json::json!({
                "accent": "orange",
                "language": "fr"
            }))),
            AppSettings::default()
        );
    }

    #[test]
    fn supported_settings_are_kept() {
        assert_eq!(
            normalize_app_settings(Some(&serde_json::json!({
                "accent": "green",
                "language": "es"
            }))),
            AppSettings {
                version: 1,
                accent: "green".to_string(),
                language: "es".to_string(),
            }
        );
    }
}
