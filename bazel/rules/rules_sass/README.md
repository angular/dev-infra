# rules_sass

> [!IMPORTANT]
> The source code for this library is maintained in the [angular/dev-infra](https://github.com/angular/dev-infra/tree/main/bazel/rules/rules_sass) repository.
> Please open any issues or pull requests in that repository.

## Usage

Add the dependency for `rules_sass` to your `MODULE.bazel` file.

```starlark
bazel_dep(name = "rules_sass")

git_override(
    module_name = "rules_sass",
    remote = "https://github.com/angular/rules_sass.git",
    commit = "{SHA}",
)
```

### Batch entrypoints

`sass_bundle` is an opt-in alternative to multiple `sass_binary` targets when
entrypoints share dependencies and compiler options:

```starlark
load("@rules_sass//src:index.bzl", "sass_bundle")

sass_bundle(
    name = "pages",
    srcs = ["home.scss", "about.scss"],
    output_dir = "css",
    deps = [":shared_sass"],
    include_paths = ["./styles"],
)
```

This emits `css/home.css`, `css/about.css`, and, by default, their `.map`
files as declared outputs and runfiles. As with `sass_binary`, `sourcemap`
defaults to `True`, `output_style` to `expanded`, and `sourcemap_embed_sources` to `False`;
`module_mappings` is also supported. Source entrypoints must be in the same
package as the bundle (as with `sass_binary`). Entry filenames must have
distinct stems, ignoring case on macOS; two `index.scss` files need separate
bundles with distinct `output_dir` values. A `.css` entrypoint also needs an
`output_dir` to keep its output separate from the copied input.

Source maps in runfiles may refer to Sass sources that are not included in
runfiles. Set `sourcemap_embed_sources = True` when distributing the maps on
their own, or provide the referenced source files alongside them.

One Sass action avoids per-entrypoint process and Bazel action overhead, but any
edit to a shared input invalidates the whole bundle. Group entrypoints that are
usually rebuilt together; keep separate `sass_binary` targets when fine-grained
incrementality or parallel compilation is more important. At high parallelism,
bundling may not beat independent actions; benchmark representative edits.

Bundles advertise optional verified executable caching to Bazel's Darwin
clone-input sandbox. Bazel versions without that feature ignore the hint; it
does not enable cloning on its own or change existing `sass_binary` action keys.
