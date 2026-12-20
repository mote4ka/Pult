use crate::domain::{Failure, Result};
use std::io::Write;
use std::path::Path;

fn write_theme(path: &Path, json: &str) -> Result<()> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err(Failure("Сохраните тему с расширением .json."));
    }
    let mut file = std::fs::File::create_new(path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::AlreadyExists {
            Failure("Файл уже существует. Выберите другое имя.")
        } else {
            Failure("Не удалось создать файл темы. Проверьте права на папку.")
        }
    })?;
    file.write_all(json.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|_| Failure("Не удалось записать тему. Проверьте свободное место."))
}

#[tauri::command]
pub async fn export_theme(json: String) -> Result<bool> {
    if json.len() > 16384
        || !serde_json::from_str::<serde_json::Value>(&json)
            .is_ok_and(|v| (v["version"] == 1 || v["version"] == 2) && v["theme"].is_object())
    {
        return Err(Failure("Не удалось прочитать тему."));
    }
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title(crate::language::label(
            "Save Pult theme",
            "Сохранить тему Pult",
            "保存 Pult 主题",
        ))
        .set_file_name("pult-theme.json")
        .add_filter(
            crate::language::label("Pult theme", "Тема Pult", "Pult 主题"),
            &["json"],
        )
        .save_file()
        .await
    else {
        return Ok(false);
    };
    write_theme(file.path(), &json)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_creates_new_json_files() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("theme.json");
        assert!(write_theme(&path.with_extension("exe"), "test").is_err());
        write_theme(&path, "original").unwrap();
        assert!(write_theme(&path, "new").is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "original");
    }
}
