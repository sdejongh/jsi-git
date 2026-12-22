//! What a repository can contain besides its history: notes, replacements, grafts, stashes, other
//! worktrees, objects borrowed from another repository. A rewrite must leave it alone, except the
//! files of the other worktrees.

use std::{collections::BTreeMap, fs};

use git_core::testkit::{Sandbox, TestRepo};

use crate::{
    random::Random,
    state::Visible,
    world::{Files, Head, World},
};

/// Another worktree, always clean.
pub struct Linked {
    pub repo: TestRepo,
    /// The ref that moves it: its branch, or its own HEAD.
    pub name: String,
    pub before: Visible,
}

pub fn add(
    random: &mut Random,
    world: &World,
    sandbox: &Sandbox,
    repo: &TestRepo,
) -> Option<Linked> {
    let git_dir = repo.path().join(".git");
    let commit = |random: &mut Random| random.pick(&world.order).clone();
    if random.chance(25) {
        for _ in 0..2 {
            let id = commit(random);
            repo.run(&["notes", "add", "-f", "-m", "hunter2 in a note", &id]);
        }
    }
    if random.chance(15) {
        // The first commit has no parent any more, or another one.
        let mut line = commit(random);
        if random.chance(50) {
            let parent = &world.order[0];
            if *parent != line {
                line = format!("{line} {parent}");
            }
        }
        fs::create_dir_all(git_dir.join("info")).unwrap();
        fs::write(git_dir.join("info/grafts"), line + "\n").unwrap();
    }
    if random.chance(25) {
        for number in 0..2 {
            repo.write("only stashed", format!("{number}"));
            repo.run(&["stash", "push", "--quiet", "--include-untracked"]);
        }
    }
    if random.chance(25) {
        repo.run(&["repack", "-a", "-d", "-q"]);
        let other = sandbox.path().join("borrowed/objects");
        fs::create_dir_all(&other).unwrap();
        fs::rename(git_dir.join("objects/pack"), other.join("pack")).unwrap();
        fs::create_dir_all(git_dir.join("objects/pack")).unwrap();
        let target = match random.chance(50) {
            true => "../../../borrowed/objects".to_owned(),
            false => other.to_str().unwrap().to_owned(),
        };
        fs::write(git_dir.join("objects/info/alternates"), target + "\n").unwrap();
    }
    let linked = random
        .chance(30)
        .then(|| add_worktree(random, world, sandbox, repo));
    // Not one that is checked out: git would show other files than those of the commit.
    let (old, new) = (
        random.pick(&world.order).clone(),
        random.pick(&world.order).clone(),
    );
    let is_used = repo.rev("HEAD") == old
        || linked
            .as_ref()
            .is_some_and(|linked| linked.repo.rev("HEAD") == old);
    if random.chance(25) && old != new && !is_used {
        repo.run(&["replace", "-f", &old, &new]);
    }
    let mut linked = linked?;
    linked.before = Visible::read(&linked.repo);
    Some(linked)
}

fn add_worktree(random: &mut Random, world: &World, sandbox: &Sandbox, repo: &TestRepo) -> Linked {
    let branches: Vec<&String> = world
        .refs
        .keys()
        .filter(|name| name.starts_with("refs/heads/"))
        .filter(|name| !matches!(&world.head, Head::Branch(head) if head == name))
        .collect();
    let name = if branches.is_empty() || random.chance(40) {
        let id = random.pick(&world.order).clone();
        repo.run(&["worktree", "add", "--quiet", "--detach", "../linked", &id]);
        "worktrees/linked/HEAD".to_owned()
    } else {
        let name = random.pick(&branches).to_string();
        let short = name.strip_prefix("refs/heads/").unwrap();
        repo.run(&["worktree", "add", "--quiet", "../linked", short]);
        name
    };
    let linked = sandbox.at(sandbox.path().join("linked"));
    let before = Visible::read(&linked);
    Linked {
        repo: linked,
        name,
        before,
    }
}

impl Linked {
    /// The files are those of the commit, which are `files` if they are known.
    pub fn check(&self, files: Option<&Files>, context: &str) {
        let after = Visible::read(&self.repo);
        if let Some(files) = files {
            let index: BTreeMap<String, String> = files
                .iter()
                .map(|(path, (mode, id))| {
                    (crate::reference::quote(path), format!("H {mode} {id} 0"))
                })
                .collect();
            assert_eq!(after.index, index, "other worktree: {context}");
        }
        let status = ["--no-replace-objects", "status", "--porcelain", "--ignored"];
        assert_eq!(self.repo.run(&status), "", "other worktree: {context}");
    }
}
