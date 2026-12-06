#!/bin/sh
set -eu

test_dir="$TEST_SRCDIR/$TEST_WORKSPACE/test"
if [ ! -f "$test_dir/expanded_golden.css" ]; then
  test_dir="$TEST_SRCDIR/rules_sass+/test"
fi
diff "$test_dir/expanded_golden.css" "$test_dir/bundle_maps/expanded.css"
test -s "$test_dir/bundle_maps/expanded.css.map"
test -s "$test_dir/bundle_maps/no_sourcemap.css.map"

diff "$test_dir/expanded_no_map_golden.css" "$test_dir/bundle_no_maps/expanded.css"
diff "$test_dir/no_sourcemap_golden.css" "$test_dir/bundle_no_maps/no_sourcemap.css"
test ! -e "$test_dir/bundle_no_maps/expanded.css.map"
test ! -e "$test_dir/bundle_no_maps/no_sourcemap.css.map"

diff "$test_dir/generated_golden.css" "$test_dir/bundle_generated_mapped/generated.css"
diff "$test_dir/expanded_golden.css" "$test_dir/bundle_generated_mapped/expanded.css"
test -s "$test_dir/bundle_generated_mapped/generated.css.map"
test -s "$test_dir/bundle_generated_mapped/expanded.css.map"
