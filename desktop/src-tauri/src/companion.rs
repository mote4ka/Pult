//! Run a verified, version-specific copy so the worker never pins the installed EXE.
use crate::{
    domain::{Failure, Result},
    storage::Store,
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Write},
    path::PathBuf,
};

fn executable(store: &Store) -> io::Result<PathBuf> {
    let source = std::env::current_exe()?;
    let bytes = fs::read(&source)?;
    let digest = Sha256::digest(&bytes);
    let hash = format!(
        "{:016x}",
        u64::from_be_bytes(digest[..8].try_into().unwrap())
    );
    let dir = store.file.with_file_name("workers");
    fs::create_dir_all(&dir)?;
    if dir.symlink_metadata()?.file_type().is_symlink() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = dir.join(format!(
        "pult-agent-{}-{}{}",
        env!("CARGO_PKG_VERSION"),
        hash,
        std::env::consts::EXE_SUFFIX
    ));
    if !path.try_exists()? {
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        file.write_all(&bytes)?;
        file.as_file()
            .set_permissions(source.metadata()?.permissions())?;
        file.as_file().sync_all()?;
        if let Err(e) = file.persist_noclobber(&path) {
            if e.error.kind() != io::ErrorKind::AlreadyExists {
                return Err(e.error);
            }
        }
    }
    if !path.symlink_metadata()?.is_file() || fs::read(&path)? != bytes {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(path)
}

pub(crate) fn prepare(store: &Store) -> Result<PathBuf> {
    executable(store).map_err(|_| Failure("Не удалось подготовить отдельный процесс Pult."))
}

#[cfg(test)]
mod tests {
    #[test]
    fn separate_image_is_stable_and_checked() {
        let dir = tempfile::tempdir().unwrap();
        let db = super::Store {
            file: dir.path().join("desktop.sqlite"),
            source: dir.path().join("empty"),
        };
        let image = super::prepare(&db).unwrap();
        assert_ne!(image, std::env::current_exe().unwrap());
        assert_eq!(image, super::prepare(&db).unwrap());
        std::fs::write(&image, b"wrong").unwrap();
        assert!(super::prepare(&db).is_err());
    }
}
