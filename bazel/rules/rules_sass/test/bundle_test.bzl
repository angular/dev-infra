"""Golden test for a Sass bundle's dynamically declared files."""

def _bundle_golden_test_impl(ctx):
    ctx.actions.expand_template(
        template = ctx.file._script,
        output = ctx.outputs.executable,
        substitutions = {},
        is_executable = True,
    )
    return [DefaultInfo(
        executable = ctx.outputs.executable,
        runfiles = ctx.runfiles(files = ctx.files.data),
    )]

bundle_golden_test = rule(
    implementation = _bundle_golden_test_impl,
    test = True,
    attrs = {
        "data": attr.label_list(allow_files = True),
        "_script": attr.label(default = ":bundle_golden_test.sh", allow_single_file = True),
    },
)
