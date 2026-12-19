# Local packages

A Tavi package is a folder with a `tavi.json` manifest and an entry file. Use packages to share declarations between projects. Tavi copies the files into the consuming project, so you can run the program offline and review the exact sources in Git.

## Share a rule between projects

Run these commands in a Unix shell from the Tavi repository root. Start in a fresh directory so both projects have new manifests.

```sh
tavi_cli="$PWD/cli.cjs"
sandbox=$(mktemp -d)
mkdir "$sandbox/score" "$sandbox/demo"
cd "$sandbox/score"
node "$tavi_cli" pkg init
printf 'fn points(wins) = wins * 3\n' > main.tavi

cd "$sandbox/demo"
node "$tavi_cli" pkg init
node "$tavi_cli" pkg add ../score
printf 'import "score"\nshow points(4)\n' > main.tavi
node "$tavi_cli" check main.tavi
node "$tavi_cli" main.tavi
```

The last command prints `12`. The library declares `points`. The application imports its declarations by package name and calls the function. Imported names share the application's global scope. Choose distinct names for public functions and constants.

## Read the project files

Run package commands in the directory containing the application's manifest. The example creates the following `tavi.json` in the `demo` folder.

```json
{
  "name": "demo",
  "version": "0.1.0",
  "main": "main.tavi",
  "dependencies": {
    "score": "../score"
  }
}
```

The package name starts with a lowercase ASCII letter and contains up to 63 lowercase letters, digits or hyphens. Use a numeric three-part version. The `main` field identifies the file that the loader reads when another project imports the package. The application still runs by file path.

| File or directory | Purpose |
| --- | --- |
| `tavi.json` | Project name, version, entry point and local source directories |
| `tavi.lock.json` | Dependency names, versions, entry points, source paths and SHA-256 digests |
| `tavi_modules/` | Copies of the reachable Tavi modules stored by package name and digest |

Commit the manifest and lock together. For a self-contained checkout, also commit the dependency copies under `tavi_modules/` after reviewing their source and licenses. Check that the local paths in the manifest and lock are appropriate to share.

## Install, update and remove

| Command | Behavior |
| --- | --- |
| `node cli.cjs pkg init` | Create the two metadata files in the current folder. Existing metadata is preserved. |
| `node cli.cjs pkg add ../score` | Validate a local library, copy its sources and pin their digest. Repeat this command to accept a reviewed update. |
| `node cli.cjs pkg list` | Display each locked package with its version and digest. |
| `node cli.cjs pkg install` | Verify each installed copy. Rebuild a missing copy from the original directory only when the digest matches. |
| `node cli.cjs pkg remove score` | Remove the dependency from the manifest and lock. Cached source files remain on disk. |

An import verifies the installed files against the lock. Editing the original library has no effect until you add the directory again. If a checked-in copy changes unexpectedly, restore the reviewed copy from version control. The digest covers the name, version, entry point, relative filenames and UTF-8 source contents after normalizing line endings to LF. A matching digest does not establish who wrote a package. Review changes to the lock and sources together.

## Scope and limits

- Packages are local and have no installation scripts. This version supports one level of dependencies. A library may import its own files using relative paths, such as `import "./rules.tavi"`, and cannot depend on other packages.
- Put imports at the top. Libraries can contain `let`, `fn` and typed record declarations. Expressions and `show` statements belong in the application. The installer checks names and syntax without running the module.
- Use portable ASCII filenames with letters, digits, hyphens, underscores and interior periods. Keep each file inside the library directory. The installer rejects symbolic links, hard-linked source files, import cycles and case-insensitive filename collisions.
- The package limit is 128 source files, 32 levels of imports and 100,000 source characters. The complete application must also fit the [language limits](reference.md#errors-and-limits).

For an import problem, run the [checker](tooling.md#check-code-without-running-it) on the application file. Use the original local directory to edit a dependency, then run `pkg add` again after reviewing your changes.
