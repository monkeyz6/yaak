use crate::error::Error::{GitRepoNotFound, GitUnknown};
use crate::error::{Error, Result};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};

#[derive(Debug, Clone)]
pub struct GitRepositoryPaths {
    pub workdir: PathBuf,
    pub gitdir: PathBuf,
    pub commondir: PathBuf,
}

pub(crate) fn open_repo(dir: &Path) -> crate::error::Result<git2::Repository> {
    match git2::Repository::discover(dir) {
        Ok(r) => Ok(r),
        Err(e) if e.code() == git2::ErrorCode::NotFound => Err(GitRepoNotFound(dir.to_path_buf())),
        Err(e) => Err(GitUnknown(e)),
    }
}

// Index mutations read-modify-write the git index, so concurrent invocations
// (eg. rapid checkbox clicks in the commit dialog) clobber each other and
// silently drop stagings. Serialize them per repository. Each repo leaks one
// small mutex — bounded by the handful of repos a user syncs.
static REPO_LOCKS: LazyLock<Mutex<HashMap<PathBuf, &'static Mutex<()>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn lock_repo(dir: &Path) -> MutexGuard<'static, ()> {
    let key = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let lock: &'static Mutex<()> = {
        let mut locks = REPO_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
        locks.entry(key).or_insert_with(|| Box::leak(Box::new(Mutex::new(()))))
    };
    lock.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn git_repository_paths(dir: &Path) -> Result<GitRepositoryPaths> {
    let repo = open_repo(dir)?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| Error::GenericError("Git repository does not have a worktree".into()))?
        .to_path_buf();
    Ok(GitRepositoryPaths {
        workdir: workdir.clone(),
        gitdir: repo.path().to_path_buf(),
        // Same as gitdir except for linked worktrees, where shared refs and
        // packed-refs live in the main repository's git directory
        commondir: repo.commondir().to_path_buf(),
    })
}

pub fn git_path_is_ignored(dir: &Path, rela_path: &Path) -> Result<bool> {
    let repo = open_repo(dir)?;
    Ok(repo.status_should_ignore(rela_path)?)
}
