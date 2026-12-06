# Copyright 2025 The Bazel Authors. All rights reserved.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#    http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# Fork of: https://github.com/bazelbuild/rules_sass.

"Compile Sass files to CSS"

load("@bazel_lib//lib:copy_to_bin.bzl", "COPY_FILE_TO_BIN_TOOLCHAINS", "copy_file_to_bin_action")
load("@rules_sass//src/shared:collect_transitive.bzl", "collect_transitive_mappings", "collect_transitive_sources")
load("@rules_sass//src/shared:extensions.bzl", "ALLOWED_SRC_FILE_EXTENSIONS")
load("@rules_sass//src/shared:providers.bzl", "SassInfo")

def _run_sass(ctx, inputs, outputs, compiler_binary, source_destination_args, cache_executable = False):
    """Compile one or more Sass entrypoints in a single action."""

    # Create mappings manifest for our custom Dart importer.
    # We also adjust the package-relative mappings to execroot paths.
    mappings_config = ctx.actions.declare_file("%s_mappings.json" % ctx.attr.name)

    # Set initial module_mappings using the transitive mappings from dependency mappings.
    module_mappings = collect_transitive_mappings(ctx.attr.deps)
    for (key, value) in ctx.attr.module_mappings.items():
        module_mappings[key] = "%s/%s/%s" % (ctx.bin_dir.path, ctx.label.package, value)
    ctx.actions.write(
        output = mappings_config,
        content = json.encode(module_mappings),
    )

    # The Sass CLI expects inputs like
    # sass <flags> <input_filename> <output_filename>
    args = ctx.actions.args()

    # Add module mappings path as first argument to our custom Sass binary.
    args.add(mappings_config.path)

    # By default, the CLI of Sass writes the output file even if compilation failures have been
    # reported. We don't want this behavior in the Bazel action, as writing the actual output
    # file could let the compilation action appear successful. Instead, if we do not write any
    # file on error, Bazel will never report the action as successful if an error occurred.
    # https://sass-lang.com/documentation/cli/dart-sass#error-css
    args.add("--no-error-css")

    # Flags (see https://github.com/sass/dart-sass/blob/master/lib/src/executable/options.dart)
    args.add_joined(["--style", ctx.attr.output_style], join_with = "=")

    if not ctx.attr.sourcemap:
        args.add("--no-source-map")
    elif ctx.attr.sourcemap_embed_sources:
        args.add("--embed-sources")

    # Sources for compilation are expected to only exist in the bazel-bin.
    # Entry points and library sources are copied to the bin directory.
    for prefix in [ctx.bin_dir.path]:
        args.add("--load-path=%s/" % prefix)
        for include_path in ctx.attr.include_paths:
            args.add("--load-path=%s/%s" % (prefix, include_path))

    # Bundles pass source:destination pairs; sass_binary retains its two arguments.
    # Sass writes each sourcemap implicitly beside its CSS output.
    args.add_all(source_destination_args)

    ctx.actions.run(
        mnemonic = "SassCompiler",
        executable = compiler_binary,
        inputs = collect_transitive_sources(inputs + [mappings_config], ctx.attr.deps),
        tools = [compiler_binary],
        arguments = [args],
        outputs = outputs,
        execution_requirements = {"supports-darwin-clone-cached-executable": "1"} if cache_executable else {},
    )

def _sass_binary_impl(ctx):
    # Make sure the output CSS is available in runfiles if used as a data dep.
    if ctx.attr.sourcemap:
        map_file = ctx.outputs.map_file
        outputs = [ctx.outputs.css_file, map_file]
    else:
        map_file = None
        outputs = [ctx.outputs.css_file]

    compiler_info = ctx.toolchains["@rules_sass//src/toolchain:toolchain_type"].sass_compiler
    compiler_binary = compiler_info.binary

    # We always copy all Sass files to bazel-bin for more predictable file layouts.
    copied_src = copy_file_to_bin_action(ctx, ctx.file.src)

    _run_sass(
        ctx,
        [copied_src],
        outputs,
        compiler_binary,
        [copied_src.path, ctx.outputs.css_file.path],
    )
    return DefaultInfo(runfiles = ctx.runfiles(files = outputs))

def _sass_bundle_impl(ctx):
    compiler_info = ctx.toolchains["@rules_sass//src/toolchain:toolchain_type"].sass_compiler
    compiler_binary = compiler_info.binary
    copied_srcs = []
    outputs = []
    pairs = []
    output_names = {}

    for src in ctx.files.srcs:
        output_name = _strip_extension(src.basename) + ".css"
        if src.extension == "css" and not ctx.attr.output_dir:
            fail("sass_bundle CSS entrypoint %s requires output_dir to avoid overwriting its input" % src.path)
        folded_name = output_name.lower()
        if folded_name in output_names:
            fail("sass_bundle entrypoints %s and %s both produce %s; use separate bundles" % (
                output_names[folded_name],
                src.path,
                output_name,
            ))
        output_names[folded_name] = src.path

        copied_src = copy_file_to_bin_action(ctx, src)
        copied_srcs.append(copied_src)
        css_path = "/".join([p for p in [ctx.attr.output_dir, output_name] if p])
        css_output = ctx.actions.declare_file(css_path)
        outputs.append(css_output)
        if ctx.attr.sourcemap:
            outputs.append(ctx.actions.declare_file(css_path + ".map"))
        pairs.append("%s:%s" % (copied_src.path, css_output.path))

    input_paths = {src.path: True for src in copied_srcs}
    for output in outputs:
        if output.path in input_paths:
            fail("sass_bundle output %s overlaps an input; choose a different output_dir" % output.path)

    _run_sass(ctx, copied_srcs, outputs, compiler_binary, pairs, cache_executable = True)
    return DefaultInfo(
        files = depset(outputs),
        runfiles = ctx.runfiles(files = outputs),
    )

def _sass_binary_outputs(src, output_name, output_dir, sourcemap):
    output_name = output_name or _strip_extension(src.name) + ".css"
    css_file = "/".join([p for p in [output_dir, output_name] if p])

    outputs = {
        "css_file": css_file,
    }

    if sourcemap:
        outputs["map_file"] = "%s.map" % css_file

    return outputs

def _strip_extension(path):
    """Removes the final extension from a path."""
    components = path.split(".")
    components.pop()
    return ".".join(components)

sass_binary = rule(
    implementation = _sass_binary_impl,
    outputs = _sass_binary_outputs,
    attrs = {
        "src": attr.label(
            doc = "Sass entrypoint file",
            mandatory = True,
            allow_single_file = ALLOWED_SRC_FILE_EXTENSIONS,
        ),
        "sourcemap": attr.bool(
            default = True,
            doc = "Whether source maps should be emitted.",
        ),
        "sourcemap_embed_sources": attr.bool(
            default = False,
            doc = "Whether to embed source file contents in source maps.",
        ),
        "include_paths": attr.string_list(
            doc = "Additional directories to search when resolving imports",
        ),
        "output_dir": attr.string(
            doc = "Output directory, relative to this package.",
            default = "",
        ),
        "output_name": attr.string(
            doc = """Name of the output file, including the .css extension.

                By default, this is based on the `src` attribute: if `styles.scss` is
                the `src` then the output file is `styles.css.`.
                You can override this to be any other name.
                Note that some tooling may assume that the output name is derived from
                the input name, so use this attribute with caution.""",
            default = "",
        ),
        "output_style": attr.string(
            doc = "How to style the compiled CSS",
            default = "expanded",
            values = [
                "expanded",
                "compressed",
            ],
        ),
        "deps": attr.label_list(
            doc = "sass_library targets to include in the compilation",
            providers = [SassInfo],
            allow_files = False,
        ),
        "module_mappings": attr.string_dict(
            doc = """Dictionary of module names to their package-relative folders.
              This enables module mappings as with a custom loader but doesn't require slower JavaScript Sass.
            """,
        ),
    },
    toolchains = ["@rules_sass//src/toolchain:toolchain_type"] + COPY_FILE_TO_BIN_TOOLCHAINS,
)

sass_bundle = rule(
    implementation = _sass_bundle_impl,
    attrs = {
        "srcs": attr.label_list(
            doc = "Distinct Sass entrypoints in this package; output CSS uses each basename.",
            mandatory = True,
            allow_empty = False,
            allow_files = [".sass", ".scss", ".css"],
        ),
        "output_dir": attr.string(
            doc = "Output directory, relative to this package.",
            default = "",
        ),
        "sourcemap": attr.bool(
            default = True,
            doc = "Whether source maps should be emitted.",
        ),
        "sourcemap_embed_sources": attr.bool(
            default = False,
            doc = "Whether to embed source file contents in source maps.",
        ),
        "include_paths": attr.string_list(
            doc = "Additional directories to search when resolving imports",
        ),
        "output_style": attr.string(
            doc = "How to style the compiled CSS",
            default = "expanded",
            values = ["expanded", "compressed"],
        ),
        "deps": attr.label_list(
            doc = "sass_library targets to include in the compilation",
            providers = [SassInfo],
            allow_files = False,
        ),
        "module_mappings": attr.string_dict(
            doc = "Dictionary of module names to their package-relative folders.",
        ),
    },
    toolchains = ["@rules_sass//src/toolchain:toolchain_type"] + COPY_FILE_TO_BIN_TOOLCHAINS,
)
