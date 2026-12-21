use crate::error::Result;
use crate::repository::{lock_repo, open_repo};
use git2::IndexAddOption;
use log::info;
use std::path::{Path, PathBuf};

pub fn git_add(dir: &Path, rela_paths: &[PathBuf]) -> Result<()> {
    if rela_paths.is_empty() {
        return Ok(());
    }

    // Serialize against other index mutations — concurrent read-modify-write
    // cycles on the index silently drop each other's entries.
    let _guard = lock_repo(dir);

    // One repo open, one index write for the whole batch — per-path loops cost
    // seconds each in large repos and multiply into minutes for big commits.
    let repo = open_repo(dir)?;
    let mut index = repo.index()?;

    info!("Staging {} file(s) to {dir:?}", rela_paths.len());
    index.add_all(rela_paths, IndexAddOption::DEFAULT, None)?;
    index.write()?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write_files(dir: &Path, names: &[&str]) -> Vec<PathBuf> {
        names
            .iter()
            .map(|name| {
                fs::write(dir.join(name), format!("content of {name}")).unwrap();
                PathBuf::from(name)
            })
            .collect()
    }

    fn staged_paths(dir: &Path) -> Vec<String> {
        let repo = git2::Repository::discover(dir).unwrap();
        let mut paths = Vec::new();
        for entry in repo.statuses(None).unwrap().iter() {
            if entry.status().intersects(
                git2::Status::INDEX_NEW
                    | git2::Status::INDEX_MODIFIED
                    | git2::Status::INDEX_DELETED,
            ) {
                paths.push(entry.path().unwrap().to_string());
            }
        }
        paths.sort();
        paths
    }

    #[test]
    fn batch_add_stages_all_files() {
        let tmp = tempfile::tempdir().unwrap();
        git2::Repository::init(tmp.path()).unwrap();
        let paths = write_files(tmp.path(), &["a.yaml", "b.yaml", "c.yaml"]);

        git_add(tmp.path(), &paths).unwrap();

        assert_eq!(staged_paths(tmp.path()), vec!["a.yaml", "b.yaml", "c.yaml"]);
    }

    #[test]
    fn unstage_batch_restores_all_files() {
        use crate::git_unstage;
        let tmp = tempfile::tempdir().unwrap();
        git2::Repository::init(tmp.path()).unwrap();
        let paths = write_files(tmp.path(), &["a.yaml", "b.yaml"]);

        git_add(tmp.path(), &paths).unwrap();
        assert_eq!(staged_paths(tmp.path()).len(), 2);

        git_unstage(tmp.path(), &paths).unwrap();
        assert_eq!(staged_paths(tmp.path()).len(), 0);
    }

    #[test]
    fn concurrent_adds_do_not_lose_entries() {
        let tmp = tempfile::tempdir().unwrap();
        git2::Repository::init(tmp.path()).unwrap();
        let names = vec!["a.yaml", "b.yaml", "c.yaml", "d.yaml", "e.yaml", "f.yaml"];
        let paths = write_files(tmp.path(), &names);
        let dir = tmp.path().to_path_buf();

        // Hammer the index from parallel threads; without serialization the
        // read-modify-write cycles clobber each other and drop entries.
        std::thread::scope(|scope| {
            for path in &paths {
                let dir = dir.clone();
                scope.spawn(move || {
                    git_add(&dir, std::slice::from_ref(path)).unwrap();
                });
            }
        });

        assert_eq!(staged_paths(tmp.path()), names);
    }
}
