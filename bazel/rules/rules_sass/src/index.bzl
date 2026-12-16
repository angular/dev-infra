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

load("@rules_sass//src/rules:npm_sass_library.bzl", _npm_sass_library = "npm_sass_library")
load("@rules_sass//src/rules:sass_binary.bzl", _sass_binary = "sass_binary", _sass_bundle = "sass_bundle")
load("@rules_sass//src/rules:sass_library.bzl", _sass_library = "sass_library")

sass_binary = _sass_binary
sass_bundle = _sass_bundle
sass_library = _sass_library
npm_sass_library = _npm_sass_library
