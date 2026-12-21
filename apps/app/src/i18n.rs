use serde_json::Value;
use std::collections::HashMap;
use std::env;

const STRINGS_JSON: &str = include_str!("../../shared/strings.json");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    En,
    Vi,
    Zh,
    Fr,
    Pt,
}

impl Lang {
    pub fn code(self) -> &'static str {
        match self {
            Lang::En => "en",
            Lang::Vi => "vi",
            Lang::Zh => "zh",
            Lang::Fr => "fr",
            Lang::Pt => "pt",
        }
    }

    pub fn from_locale(tag: &str) -> Option<Self> {
        let lower = tag.trim().to_ascii_lowercase();
        if lower.is_empty() || lower == "c" || lower == "posix" {
            return None;
        }
        let primary = lower.split(&['-', '_', '.', '@'][..]).next().unwrap_or("");
        match primary {
            "vi" => Some(Lang::Vi),
            "zh" => Some(Lang::Zh),
            "fr" => Some(Lang::Fr),
            "pt" => Some(Lang::Pt),
            "en" => Some(Lang::En),
            _ => None,
        }
    }

    pub fn detect() -> Self {
        for key in ["NOOKDECK_LANG", "LC_ALL", "LC_MESSAGES", "LANGUAGE", "LANG"] {
            if let Ok(v) = env::var(key) {
                for part in v.split(':') {
                    if let Some(lang) = Self::from_locale(part) {
                        return lang;
                    }
                }
            }
        }
        Lang::En
    }
}

#[derive(Debug, Clone)]
pub struct Strings {
    en: HashMap<String, String>,
    active: HashMap<String, String>,
}

impl Strings {
    pub fn load(lang: Lang) -> Self {
        let root: Value = serde_json::from_str(STRINGS_JSON).unwrap_or(Value::Null);
        let en = extract_table(&root, "en");
        let active = if lang == Lang::En {
            en.clone()
        } else {
            extract_table(&root, lang.code())
        };
        Self { en, active }
    }

    pub fn t(&self, key: &str) -> String {
        if let Some(v) = self.active.get(key) {
            return v.clone();
        }
        if let Some(v) = self.en.get(key) {
            return v.clone();
        }
        key.to_string()
    }

    pub fn fmt(&self, key: &str, vars: &[(&str, &str)]) -> String {
        let mut s = self.t(key);
        for (k, v) in vars {
            s = s.replace(&format!("{{{}}}", k), v);
        }
        s
    }

    pub fn phones(&self, count: usize) -> String {
        match count {
            0 => self.t("menu.phones.none"),
            1 => self.t("menu.phones.one"),
            n => self.fmt("menu.phones.other", &[("count", &n.to_string())]),
        }
    }
}

fn extract_table(root: &Value, code: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(obj) = root.get(code).and_then(Value::as_object) {
        for (k, v) in obj {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_locales() {
        assert_eq!(Lang::from_locale("vi_VN.UTF-8"), Some(Lang::Vi));
        assert_eq!(Lang::from_locale("zh-Hans-CN"), Some(Lang::Zh));
        assert_eq!(Lang::from_locale("fr-CA"), Some(Lang::Fr));
        assert_eq!(Lang::from_locale("pt-BR"), Some(Lang::Pt));
        assert_eq!(Lang::from_locale("en-US"), Some(Lang::En));
        assert_eq!(Lang::from_locale("C"), None);
    }

    #[test]
    fn required_keys_exist_across_all_locales_without_em_dash() {
        let keys = [
            "app.name",
            "status.running",
            "status.stopped",
            "status.starting",
            "status.stopping",
            "status.restarting",
            "tray.tooltip.running",
            "tray.tooltip.stopped",
            "menu.phones.none",
            "menu.phones.one",
            "menu.phones.other",
            "menu.openApp",
            "menu.desktopDeck",
            "menu.hideDesktopDeck",
            "menu.pair",
            "menu.start",
            "menu.stop",
            "menu.restart",
            "menu.help",
            "menu.openBrowser",
            "menu.help.logs",
            "menu.help.docs",
            "menu.help.website",
            "menu.star",
            "menu.kofi",
            "menu.version",
            "menu.quit",
            "manage.title",
            "deck.title",
            "deck.pinOnTop",
        ];
        for lang in [Lang::En, Lang::Vi, Lang::Zh, Lang::Fr, Lang::Pt] {
            let s = Strings::load(lang);
            for k in keys {
                let v = s.t(k);
                assert_ne!(v, k, "missing {} in {:?}", k, lang);
                assert!(!v.is_empty(), "empty {} in {:?}", k, lang);
                assert!(!v.contains('\u{2014}'), "em dash in {} ({:?})", k, lang);
            }
        }
    }
}
