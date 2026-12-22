//! Preferences of the user.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
};

use forge::{ForgeConfig, PlatformKind};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};
use ts_rs::TS;

use crate::{
    error::{AppError, AppErrorKind, AppResult},
    store::{Document, Store},
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct Settings {
    pub interface: InterfaceSettings,
    pub fetch: FetchSettings,
    pub confirmations: ConfirmationSettings,
    pub tools: ToolSettings,
    pub forge: ForgeSettings,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct InterfaceSettings {
    pub mode: InterfaceMode,
    pub theme: Theme,
    pub language: Language,
    pub reduce_motion: bool,
    /// Whether the first screen was completed or skipped.
    pub onboarded: bool,
    pub sidebar_collapsed: SidebarCollapsed,
    /// Tips the user closed for good.
    pub dismissed_tips: Vec<String>,
    /// Sections folded in the sidebar and in the lists.
    pub collapsed_sections: Vec<String>,
    /// Preferences of the views, by view. Only the UI knows what they mean. Setting this replaces
    /// all of them.
    #[ts(type = "Record<string, unknown>")]
    pub views: BTreeMap<String, Value>,
}

/// Whether the sidebar is a narrow column of tiles, in each mode.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct SidebarCollapsed {
    pub guided: bool,
    pub compact: bool,
    pub visual: bool,
}

impl Default for SidebarCollapsed {
    fn default() -> Self {
        Self {
            guided: false,
            compact: false,
            visual: true,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum InterfaceMode {
    #[default]
    Guided,
    Compact,
    Visual,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum Language {
    #[default]
    System,
    En,
    Fr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct FetchSettings {
    /// Whether the open repositories are fetched regularly.
    pub automatic: bool,
    /// From 1 to 1440.
    pub interval_minutes: u32,
    pub prune: bool,
    /// How often the repositories that are not open are refreshed in the sidebar, without network
    /// access. From 10 to 3600.
    pub refresh_seconds: u32,
}

impl Default for FetchSettings {
    fn default() -> Self {
        Self {
            automatic: true,
            interval_minutes: 10,
            prune: false,
            refresh_seconds: 60,
        }
    }
}

/// Which operations ask for a confirmation. By default, only those that cannot be undone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ConfirmationSettings {
    pub force_push: bool,
    pub delete_remote_branch: bool,
    pub discard_changes: bool,
    pub hard_reset: bool,
    pub delete_branch: bool,
    pub drop_stash: bool,
}

impl Default for ConfirmationSettings {
    fn default() -> Self {
        Self {
            force_push: true,
            delete_remote_branch: true,
            discard_changes: false,
            hard_reset: false,
            delete_branch: false,
            drop_stash: false,
        }
    }
}

/// External programs. `None` means the default of the system.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ToolSettings {
    /// Absolute path of the git program.
    pub git_path: Option<String>,
    pub editor: Option<ToolCommand>,
    pub terminal: Option<ToolCommand>,
    /// Name of a tool that `git difftool` knows.
    pub diff_tool: Option<String>,
    /// Name of a tool that `git mergetool` knows.
    pub merge_tool: Option<String>,
}

/// A program and its arguments. It does not go through a shell.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ToolCommand {
    pub program: String,
    /// `{path}` is replaced with the file or directory to open. Without it, the path is added at
    /// the end.
    pub args: Vec<String>,
}

/// Accounts on hosting platforms. Their tokens are in the keyring.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export)]
pub struct ForgeSettings {
    pub accounts: Vec<ForgeAccount>,
    /// The account that serves the remotes of a host, for the hosts whose name does not tell: SSH
    /// aliases, or a server with another name for SSH.
    pub hosts: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct ForgeAccount {
    pub id: String,
    pub platform: PlatformKind,
    /// Address of the web interface, without a slash at the end. The token only goes there.
    pub web_url: String,
    pub login: String,
    pub name: Option<String>,
    /// The user accepts that the token travels without encryption.
    #[serde(default)]
    pub allow_insecure_http: bool,
    /// The user accepts that git signs in with the token over HTTPS.
    #[serde(default)]
    pub use_for_git: bool,
}

impl ForgeAccount {
    pub fn config(&self) -> ForgeConfig {
        ForgeConfig {
            allow_insecure_http: self.allow_insecure_http,
            ..ForgeConfig::new(self.platform, &self.web_url)
        }
    }
}

impl Settings {
    fn check(&self) -> Result<(), String> {
        if !(1..=1440).contains(&self.fetch.interval_minutes) {
            return Err("intervalMinutes must be from 1 to 1440".to_owned());
        }
        if !(10..=3600).contains(&self.fetch.refresh_seconds) {
            return Err("refreshSeconds must be from 10 to 3600".to_owned());
        }
        let commands = [&self.tools.editor, &self.tools.terminal];
        if commands
            .into_iter()
            .flatten()
            .any(|command| command.program.trim().is_empty())
        {
            return Err("a tool needs a program".to_owned());
        }
        let git_path = self.tools.git_path.as_deref();
        if git_path.is_some_and(|path| !std::path::Path::new(path).is_absolute()) {
            return Err("gitPath must be an absolute path".to_owned());
        }
        let mut ids = BTreeSet::new();
        for account in &self.forge.accounts {
            account.config().api_base().map_err(|e| e.to_string())?;
            if account.login.trim().is_empty() || !ids.insert(&account.id) {
                return Err("an account needs a login and its own id".to_owned());
            }
        }
        Ok(())
    }

    fn checked(value: Value) -> Result<Self, String> {
        let settings: Self = serde_json::from_value(value).map_err(|error| error.to_string())?;
        settings.check()?;
        Ok(settings)
    }
}

impl Document for Settings {
    const VERSION: u64 = 1;

    /// One bad value only resets that one.
    fn from_json(value: Value) -> (Self, Vec<String>) {
        let mut problems = Vec::new();
        let Value::Object(given) = value else {
            return (Self::default(), vec!["it is not an object".to_owned()]);
        };
        let mut settings = to_json(&Self::default());
        for (section, values) in given {
            // Unknown sections come from another version.
            let Some(Value::Object(known)) = settings.get(&section).cloned() else {
                continue;
            };
            let Value::Object(values) = values else {
                problems.push(format!("'{section}' is not an object"));
                continue;
            };
            for (name, value) in values {
                if !known.contains_key(&name) {
                    continue;
                }
                let previous = settings[&section][&name].take();
                settings[&section][&name] = value;
                if let Err(problem) = Self::checked(Value::Object(settings.clone())) {
                    problems.push(format!("'{section}.{name}': {problem}"));
                    settings[&section][&name] = previous;
                }
            }
        }
        (parse(Value::Object(settings)), problems)
    }
}

fn to_json(value: &impl Serialize) -> Map<String, Value> {
    match serde_json::to_value(value) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    }
}

fn parse<T: DeserializeOwned + Default>(value: Value) -> T {
    serde_json::from_value(value).unwrap_or_default()
}

/// The settings in use, saved at each change.
pub struct SettingsState {
    store: Store<Settings>,
    current: Mutex<Settings>,
}

impl SettingsState {
    pub fn load(store: Store<Settings>) -> (Self, Option<AppError>) {
        let (settings, problem) = store.load();
        let state = Self {
            store,
            current: Mutex::new(settings),
        };
        (state, problem)
    }

    pub fn get(&self) -> Settings {
        crate::lock(&self.current).clone()
    }

    /// Changes the values present in `patch`, which has the shape of [`Settings`] with everything
    /// optional. Refuses the whole patch if one of them is invalid.
    pub fn update(&self, patch: Value) -> AppResult<Settings> {
        let invalid = |reason: String| AppError::new(AppErrorKind::InvalidSettings, reason);
        let mut current = crate::lock(&self.current);
        let mut settings = Value::Object(to_json(&*current));
        merge(&mut settings, patch, 2).map_err(invalid)?;
        let settings = Settings::checked(settings).map_err(invalid)?;
        self.store.save(&settings)?;
        *current = settings.clone();
        Ok(settings)
    }

    pub fn change_forge(&self, change: impl FnOnce(&mut ForgeSettings)) -> AppResult<()> {
        let mut current = crate::lock(&self.current);
        let mut settings = current.clone();
        change(&mut settings.forge);
        let invalid = |reason: String| AppError::new(AppErrorKind::InvalidSettings, reason);
        settings.check().map_err(invalid)?;
        self.store.save(&settings)?;
        *current = settings;
        Ok(())
    }
}

/// `depth` is that of the sections: below it, objects are values, replaced as a whole.
fn merge(target: &mut Value, patch: Value, depth: usize) -> Result<(), String> {
    match (target, patch) {
        (Value::Object(target), Value::Object(patch)) if depth > 0 => {
            for (name, value) in patch {
                let known = target
                    .get_mut(&name)
                    .ok_or_else(|| format!("there is no setting named '{name}'"))?;
                merge(known, value, depth - 1)?;
            }
        }
        (_, patch) if depth > 0 => return Err(format!("{patch} is not an object")),
        (target, value) => *target = value,
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn state(directory: &std::path::Path) -> SettingsState {
        SettingsState::load(Store::new(directory, "settings.json")).0
    }

    #[test]
    fn patches() {
        let directory = tempfile::tempdir().unwrap();
        let state = state(directory.path());
        assert_eq!(state.get(), Settings::default());
        let settings = state
            .update(json!({
                "interface": { "mode": "compact" },
                "tools": { "terminal": { "program": "kitty", "args": ["-d", "{path}"] } },
            }))
            .unwrap();
        assert_eq!(settings.interface.mode, InterfaceMode::Compact);
        assert_eq!(settings.interface.theme, Theme::System);
        let settings = state
            .update(json!({ "tools": { "terminal": null }, "fetch": { "prune": true } }))
            .unwrap();
        assert_eq!(settings.tools.terminal, None);
        let settings = state
            .update(json!({ "interface": {
                "views": { "diff": { "wrap": true } },
                "sidebarCollapsed": { "guided": true },
                "dismissedTips": ["staging"],
            } }))
            .unwrap();
        assert_eq!(settings.interface.views["diff"], json!({ "wrap": true }));
        assert!(settings.interface.sidebar_collapsed.guided);
        assert_eq!(self::state(directory.path()).get(), settings);
    }

    #[test]
    fn invalid_patches_change_nothing() {
        let directory = tempfile::tempdir().unwrap();
        let state = state(directory.path());
        for patch in [
            json!({ "interface": { "mode": "compact" }, "nope": {} }),
            json!({ "interface": { "mode": "compact", "nope": 1 } }),
            json!({ "interface": { "mode": "other" } }),
            json!({ "interface": { "theme": "dark" }, "fetch": { "intervalMinutes": 0 } }),
            json!({ "interface": 1 }),
            json!({ "interface": null }),
            json!({ "tools": { "editor": { "program": " " } } }),
            json!({ "tools": { "gitPath": "git" } }),
            json!(null),
        ] {
            let error = state.update(patch.clone()).unwrap_err();
            assert!(error.is(AppErrorKind::InvalidSettings), "{patch}");
        }
        assert_eq!(state.get(), Settings::default());
    }

    #[test]
    fn a_bad_value_does_not_reset_the_others() {
        let (settings, problems) = Settings::from_json(json!({
            "version": 1,
            "interface": { "mode": "visual", "theme": "purple", "language": "fr", "later": 1 },
            "fetch": { "intervalMinutes": 100_000, "prune": true },
            "confirmations": [],
            "later": {},
        }));
        assert_eq!(settings.interface.mode, InterfaceMode::Visual);
        assert_eq!(settings.interface.theme, Theme::System);
        assert_eq!(settings.interface.language, Language::Fr);
        assert_eq!(settings.fetch.interval_minutes, 10);
        assert!(settings.fetch.prune);
        assert_eq!(problems.len(), 3, "{problems:?}");
    }
}
