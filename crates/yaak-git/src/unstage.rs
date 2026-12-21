use crate::repository::{lock_repo, open_repo};
use log::info;
use std::path::{Path, PathBuf};

pub fn git_unstage(dir: &Path, rela_paths: &[PathBuf]) -> crate::error::Result<()> {
    if rela_paths.is_empty() {
        return Ok(());
    }

    let _guard = lock_repo(dir);

    let repo = open_repo(dir)?;

    let head = match repo.head() {
        Ok(h) => h,
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => {
            info!("Unstaging {} file(s) in empty branch to {dir:?}", rela_paths.len());
            // Repo has no commits, so "unstage" means remove from index
            let mut index = repo.index()?;
            for rela_path in rela_paths {
                index.remove_path(rela_path)?;
            }
            index.write()?;
            return Ok(());
        }
        Err(e) => return Err(e.into()),
    };

    // If repo has commits, update the index entries back to HEAD
    info!("Unstaging {} file(s) to {dir:?}", rela_paths.len());
    let commit = head.peel_to_commit()?;
    repo.reset_default(Some(commit.as_object()), rela_paths)?;

    Ok(())
}
