//! What the application reads by itself must never take the lock of the index: the user's own git
//! runs next to it, and fails if `index.lock` exists.

#![allow(clippy::unwrap_used)]

use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc::{self, Receiver},
    time::{Duration, SystemTime},
};

use git_core::{
    RepoPath,
    diff::{self, DiffOptions, DiffTarget, SidesOptions},
    history::{self, DescribeOptions},
    lfs, plumbing, repo, stash,
    status::{StatusOptions, UntrackedFiles, status},
    testkit::{Sandbox, TestRepo},
    validate::Revision,
};
use notify::{RecursiveMode, Watcher};

/// Records every appearance of `index.lock`, however short: events are queued, nothing is polled.
struct LockDetector {
    git_dir: PathBuf,
    events: Receiver<notify::Result<notify::Event>>,
    probes: u32,
    _watcher: notify::RecommendedWatcher,
}

impl LockDetector {
    fn new(repo: &TestRepo) -> Self {
        let git_dir = repo.path().join(".git");
        let (sender, events) = mpsc::channel();
        let mut watcher = notify::recommended_watcher(sender).unwrap();
        watcher
            .watch(&git_dir, RecursiveMode::NonRecursive)
            .unwrap();
        Self {
            git_dir,
            events,
            probes: 0,
            _watcher: watcher,
        }
    }

    /// Whether the lock appeared since the last call. A file made now marks where to stop.
    fn saw_lock(&mut self) -> bool {
        self.probes += 1;
        let marker = format!("probe-{}", self.probes);
        fs::write(self.git_dir.join(&marker), "").unwrap();
        let mut seen = false;
        loop {
            let event = self
                .events
                .recv_timeout(Duration::from_secs(10))
                .expect("the event of the marker")
                .unwrap();
            let named = |name: &str| {
                event
                    .paths
                    .iter()
                    .any(|path| path.file_name() == Some(name.as_ref()))
            };
            seen |= named("index.lock");
            if named(&marker) {
                return seen;
            }
        }
    }
}

/// Changes the date of files without changing them, so that git wants to refresh the index.
fn touch(repo: &TestRepo, files: &[&str], age: &mut u64) {
    *age += 10;
    let date = SystemTime::now() - Duration::from_secs(*age);
    for file in files {
        let path: &Path = &repo.path().join(file);
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(date)
            .unwrap();
    }
}

#[tokio::test]
async fn reads_leave_the_index_to_the_user() {
    let sandbox = Sandbox::new();
    let repo = sandbox.repo("repo");
    // `git lfs track` needs the path of the system attributes, which the sandbox turns off.
    let git = repo.git().await.with_env("GIT_ATTR_NOSYSTEM", "0");
    let has_lfs = lfs::info(&git).await.unwrap().installed;
    if has_lfs {
        lfs::install(&git, true).await.unwrap();
        lfs::track(&git, &["*.bin".to_owned()], false)
            .await
            .unwrap();
    } else {
        eprintln!("SKIPPED: git-lfs is not installed, its reads are not checked");
    }
    repo.write("same.txt", "same\n");
    repo.write("same.bin", "same\n");
    repo.write("edited.txt", "one\n");
    repo.stage_all();
    repo.commit("add");
    repo.run(&["tag", "--annotate", "--message=v1", "v1"]);
    repo.write("edited.txt", "two\n");
    repo.write("staged é.bin", "staged\n");
    repo.run(&["add", "staged é.bin"]);

    let edited = RepoPath::try_from("edited.txt").unwrap();
    let options = DiffOptions::default();
    let head = Revision::new("HEAD").unwrap();
    let mut detector = LockDetector::new(&repo);
    // A detector that sees nothing would let everything pass.
    detector.saw_lock();
    repo.run(&["add", "edited.txt"]);
    assert!(detector.saw_lock(), "`git add` takes the lock");
    repo.run(&["reset", "--quiet", "--", "edited.txt"]);
    detector.saw_lock();

    let mut age = 0;
    let mut offenders = Vec::new();
    macro_rules! check {
        ($name:literal, $read:expr) => {{
            touch(&repo, &["same.txt", "same.bin"], &mut age);
            let result = $read.await.unwrap();
            if detector.saw_lock() {
                offenders.push($name);
            }
            result
        }};
    }

    for untracked in [
        UntrackedFiles::All,
        UntrackedFiles::Directories,
        UntrackedFiles::None,
    ] {
        let options = StatusOptions {
            untracked,
            ignored: false,
        };
        check!("status", status(&git, &options));
    }
    check!("repo::operations", repo::operations(&git));
    check!("stash::list", stash::list(&git));

    let worktree = DiffTarget::Worktree {
        revision: head.clone(),
    };
    for target in [DiffTarget::Unstaged, worktree.clone()] {
        let listed = check!(
            "diff::files (worktree)",
            diff::files(&git, &target, &options)
        );
        // Without its date refreshed in the index, an untouched file must still not show.
        assert!(
            listed
                .iter()
                .all(|file| !file.path.display().ends_with("same.txt"))
        );
        check!(
            "diff::file (worktree)",
            diff::file(&git, &target, &edited, None, &options)
        );
        let sides = check!(
            "diff::sides (worktree)",
            diff::sides(&git, &target, &edited, None, &SidesOptions::default())
        );
        assert!(sides.is_some());
    }
    // Asking about the untouched file itself must not refresh the index either.
    let same = RepoPath::try_from("same.txt").unwrap();
    check!(
        "diff::file (untouched)",
        diff::file(&git, &DiffTarget::Unstaged, &same, None, &options)
    );
    check!(
        "diff::sides (untouched)",
        diff::sides(
            &git,
            &DiffTarget::Unstaged,
            &same,
            None,
            &SidesOptions::default()
        )
    );
    check!(
        "diff::files (staged)",
        diff::files(&git, &DiffTarget::Staged, &options)
    );
    let entries = check!(
        "plumbing::index_entries",
        plumbing::index_entries(&git, &[])
    );
    assert_eq!(entries.len(), if has_lfs { 5 } else { 4 });
    let describe = DescribeOptions {
        dirty: true,
        ..DescribeOptions::default()
    };
    let name = check!(
        "history::describe (dirty)",
        history::describe(&git, None, &describe)
    );
    assert_eq!(name.as_deref(), Some("v1-dirty"));

    if has_lfs {
        check!("lfs::info", lfs::info(&git));
        check!("lfs::patterns", lfs::patterns(&git));
        check!("lfs::files", lfs::files(&git));
        let changes = check!("lfs::status", lfs::status(&git));
        assert!(
            changes
                .iter()
                .any(|change| change.path.display().ends_with("staged é.bin"))
        );
    }

    offenders.dedup();
    assert!(offenders.is_empty(), "took index.lock: {offenders:?}");
}
