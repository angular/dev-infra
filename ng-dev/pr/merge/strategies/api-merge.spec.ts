/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import fs from 'fs';
import nock from 'nock';
import path from 'path';
import {
  cleanTestTmpDir,
  getMockGitClient,
  mockNgDevConfig,
  runGitInTmpDir,
  testTmpDir,
} from '../../../utils/testing/index.js';
import {PullRequest} from '../pull-request.js';
import {GithubApiMergeStrategy} from './api-merge.js';
import {TEMP_PR_HEAD_BRANCH} from './strategy.js';

describe('GithubApiMergeStrategy#merge', () => {
  const {owner, name, mainBranchName} = mockNgDevConfig.github;
  const repoApiUrl = `https://api.github.com/repos/${owner}/${name}`;

  beforeEach(() => {
    cleanTestTmpDir();
    runGitInTmpDir(['init']);
    runGitInTmpDir(['config', 'user.email', 'caretaker@angular.io']);
    runGitInTmpDir(['config', 'user.name', 'Caretaker']);
  });

  afterEach(() => nock.cleanAll());

  it('squashes fixup commits using the full message of the single normal commit', async () => {
    const title = 'fix(core): resolve the thing';
    const body = 'First paragraph of the body.\n\nSecond paragraph of the body.\n\nFixes #123';
    const commitMessage = `${title}\n\n${body}`;
    const fixupMessage = `fixup! ${title}`;

    const git = getMockGitClient(mockNgDevConfig.github, true);
    const localTargetBranch = `merge_pr_target_${mainBranchName}`;
    fs.writeFileSync(path.join(testTmpDir, 'NOTES.md'), 'initial\n');
    runGitInTmpDir(['checkout', '-B', localTargetBranch]);
    runGitInTmpDir(['add', 'NOTES.md']);
    runGitInTmpDir(['commit', '-m', 'build: initial']);
    const baseSha = runGitInTmpDir(['rev-parse', 'HEAD']);

    runGitInTmpDir(['checkout', '-B', TEMP_PR_HEAD_BRANCH]);
    fs.writeFileSync(path.join(testTmpDir, 'NOTES.md'), 'draft notes\n');
    runGitInTmpDir(['commit', '-am', commitMessage]);
    fs.writeFileSync(path.join(testTmpDir, 'NOTES.md'), 'final notes\n');
    runGitInTmpDir(['commit', '-am', fixupMessage]);
    const headSha = runGitInTmpDir(['rev-parse', 'HEAD']);
    runGitInTmpDir(['checkout', localTargetBranch]);

    let mergeParams: Record<string, unknown> | undefined;
    nock(repoApiUrl)
      .get('/pulls/1/commits')
      .query(true)
      .reply(200, [{commit: {message: commitMessage}}, {commit: {message: fixupMessage}}]);
    nock(repoApiUrl)
      .put('/pulls/1/merge', (requestBody) => {
        mergeParams = requestBody;
        return true;
      })
      .reply(200, {merged: true, sha: 'squashed-sha'});
    nock(repoApiUrl).post('/issues/1/comments').reply(201, {});

    const pr = {
      prNumber: 1,
      githubTargetBranch: mainBranchName,
      targetBranches: [mainBranchName],
      needsCommitMessageFixup: false,
      baseSha,
      headSha,
      revisionRange: `${baseSha}..${TEMP_PR_HEAD_BRANCH}`,
    } as unknown as PullRequest;

    await new GithubApiMergeStrategy(git, {default: 'auto'}).merge(pr);

    expect(mergeParams).toEqual(
      jasmine.objectContaining({merge_method: 'squash', commit_title: title, commit_message: body}),
    );
  });
});
