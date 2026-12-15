/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import {AuthenticatedGitClient} from '../../../utils/git/authenticated-git-client.js';
import {
  assertNoNodeModulesInCommitRange,
  ensureBaseCommitExistsLocally,
  ForbiddenPullRequestPathsError,
} from '../../common/validation/assert-safe-pr-files.js';
import {
  FatalMergeToolError,
  ForbiddenPullRequestFilesFatalError,
  MergeConflictsFatalError,
  MismatchedPullRequestBaseFatalError,
  MismatchedPullRequestHeadShaFatalError,
  MismatchedTargetBranchFatalError,
  UnsatisfiedBaseShaFatalError,
} from '../failures.js';
import {PullRequest} from '../pull-request.js';

/**
 * Name of a temporary branch that contains the head of a currently-processed PR. Note
 * that a branch name should be used that most likely does not conflict with other local
 * development branches.
 */
export const TEMP_PR_HEAD_BRANCH = 'merge_pr_head';

/**
 * Base class for merge strategies. A merge strategy accepts a pull request and
 * merges it into the determined target branches.
 */
export abstract class MergeStrategy {
  constructor(protected git: AuthenticatedGitClient) {}

  /**
   * Prepares a merge of the given pull request. The strategy by default will
   * fetch all target branches and the pull request into local temporary branches.
   */
  async prepare(pullRequest: PullRequest) {
    this.fetchTargetBranches(
      pullRequest.targetBranches,
      `pull/${pullRequest.prNumber}/head:${TEMP_PR_HEAD_BRANCH}`,
    );

    // The pull request was validated (approvals, CI status, target labels) against
    // `pullRequest.headSha`, the head commit the GitHub API reported when the pull request
    // was loaded. `pull/<number>/head` is a mutable ref though, so a pull request author can
    // push a new commit between that validation and this fetch. Merging whatever the ref now
    // points at would land commits that were never reviewed or checked, so we require the
    // fetched head to be exactly the validated commit and fail closed on any mismatch.
    const fetchedHeadSha = this.git.run(['rev-parse', TEMP_PR_HEAD_BRANCH]).stdout.trim();
    if (fetchedHeadSha !== pullRequest.headSha) {
      throw new MismatchedPullRequestHeadShaFatalError(pullRequest.headSha, fetchedHeadSha);
    }
  }

  /**
   * Performs the merge of the given pull request. This needs to be implemented
   * by individual merge strategies.
   *
   * @throws {FatalMergeToolError} A fatal error has occurred when attempting to merge the
   *   pull request.
   */
  abstract merge(pullRequest: PullRequest): Promise<void>;

  /**
   * Checks to confirm that a pull request in its current state is able to merge as expected to
   * the targeted branches. This method notably does not commit any attempted cherry-picks during
   * its check, but instead leaves this to the merging action.
   *
   * @throws {GitCommandError} An unknown Git command error occurred that is not
   *   specific to the pull request merge.
   * @throws {UnsatisfiedBaseShaFatalError} A fatal error if a specific is required to be present
   *   in the pull requests branch and is not present in that branch.
   * @throws {MismatchedTargetBranchFatalError} A fatal error if the pull request does not target
   *   a branch via the Github UI that is managed by merge tooling.
   */
  async check(pullRequest: PullRequest): Promise<void> {
    this.assertTargetBranchAndCommitRange(pullRequest);
    await this.checkMergeableIntoTargets(pullRequest);
  }

  /**
   * Verifies required base commits and dry-run cherry-picks the pull request into all determined
   * target branches.
   */
  protected async checkMergeableIntoTargets(pullRequest: PullRequest): Promise<void> {
    const {targetBranches, requiredBaseSha} = pullRequest;

    // In cases where a required base commit is specified for this pull request, check if
    // the pull request contains the given commit. If not, return a pull request failure.
    // This check is useful for enforcing that PRs are rebased on top of a given commit.
    // e.g. a commit that changes the code ownership validation. PRs which are not rebased
    // could bypass new codeowner ship rules.
    if (requiredBaseSha && !this.git.hasCommit(TEMP_PR_HEAD_BRANCH, requiredBaseSha)) {
      throw new UnsatisfiedBaseShaFatalError();
    }

    // First cherry-pick the PR into all local target branches in dry-run mode. This is
    // purely for testing so that we can figure out whether the PR can be cherry-picked
    // into the other target branches. We don't want to merge the PR through the API, and
    // then run into cherry-pick conflicts after the initial merge already completed.
    await this._assertMergeableOrThrow(pullRequest, targetBranches);
  }

  /**
   * Validates that the GitHub base branch is among the determined target branches, that the
   * derived base commit matches the merge base with the target branch, and that no commit in
   * the pull request touches paths under `node_modules/`.
   */
  protected assertTargetBranchAndCommitRange(
    pullRequest: PullRequest,
    options: {requireMergeBase?: boolean} = {},
  ): void {
    const {githubTargetBranch, targetBranches, baseSha, revisionRange} = pullRequest;
    // If the pull request does not have its base branch set to any determined target
    // branch, we cannot merge using the API.
    if (targetBranches.every((t) => t !== githubTargetBranch)) {
      throw new MismatchedTargetBranchFatalError(targetBranches);
    }

    ensureBaseCommitExistsLocally(this.git, baseSha, this.git.getRepoGitUrl(), githubTargetBranch);

    const localTargetBranch = this.getLocalTargetBranchName(githubTargetBranch);
    const mergeBaseResult = this.git.runGraceful([
      'merge-base',
      '--all',
      localTargetBranch,
      TEMP_PR_HEAD_BRANCH,
    ]);
    const mergeBases =
      mergeBaseResult.status === 0
        ? mergeBaseResult.stdout
            .trim()
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
    const mergeBaseSha = mergeBases.length === 1 ? mergeBases[0] : null;

    if (mergeBases.length > 1) {
      throw new MismatchedPullRequestBaseFatalError(baseSha, null, githubTargetBranch);
    }

    if (mergeBaseSha !== null) {
      if (mergeBaseSha !== baseSha) {
        throw new MismatchedPullRequestBaseFatalError(baseSha, mergeBaseSha, githubTargetBranch);
      }
    } else if (options.requireMergeBase || !this.git.isShallowRepo()) {
      throw new MismatchedPullRequestBaseFatalError(baseSha, null, githubTargetBranch);
    }

    try {
      assertNoNodeModulesInCommitRange(this.git, revisionRange);
    } catch (e) {
      if (e instanceof ForbiddenPullRequestPathsError) {
        throw new ForbiddenPullRequestFilesFatalError(e.forbiddenPaths);
      }
      throw e;
    }
  }

  /** Cleans up the pull request merge. e.g. deleting temporary local branches. */
  async cleanup(pullRequest: PullRequest) {
    // Delete all temporary target branches.
    pullRequest.targetBranches.forEach((branchName) =>
      this.git.runGraceful(['branch', '-D', this.getLocalTargetBranchName(branchName)]),
    );

    // Delete temporary branch for the pull request head.
    this.git.runGraceful(['branch', '-D', TEMP_PR_HEAD_BRANCH]);
  }

  /** Gets a deterministic local branch name for a given branch. */
  protected getLocalTargetBranchName(targetBranch: string): string {
    return `merge_pr_target_${targetBranch.replace(/\//g, '_')}`;
  }

  /**
   * Cherry-picks the given revision range into the specified target branches.
   * @returns A list of branches for which the revisions could not be cherry-picked into.
   */
  protected cherryPickIntoTargetBranches(
    revisionRange: string,
    targetBranches: string[],
    options: {
      dryRun?: boolean;
      linkToOriginalCommits?: boolean;
    } = {},
  ) {
    const cherryPickArgs = [revisionRange];
    const failedBranches: string[] = [];

    const revisionCountOutput = this.git.run(['rev-list', '--count', revisionRange]);
    const revisionCount = Number(revisionCountOutput.stdout.trim());
    if (isNaN(revisionCount)) {
      throw new FatalMergeToolError(
        'Unexpected revision range for cherry-picking. No commit count could be determined.',
      );
    }

    if (options.linkToOriginalCommits) {
      // We add `-x` when cherry-picking as that will allow us to easily jump to original
      // commits for cherry-picked commits. With that flag set, Git will automatically append
      // the original SHA/revision to the commit message. e.g. `(cherry picked from commit <..>)`.
      // https://git-scm.com/docs/git-cherry-pick#Documentation/git-cherry-pick.txt--x.
      cherryPickArgs.push('-x');
    }

    // Cherry-pick the refspec into all determined target branches.
    for (const branchName of targetBranches) {
      const localTargetBranch = this.getLocalTargetBranchName(branchName);
      // Checkout the local target branch.
      this.git.run(['checkout', localTargetBranch]);
      // Cherry-pick the refspec into the target branch.
      const cherryPickResult = this.git.runGraceful(['cherry-pick', ...cherryPickArgs]);
      if (cherryPickResult.status !== 0) {
        // Abort the failed cherry-pick. We do this because Git persists the failed
        // cherry-pick state globally in the repository. This could prevent future
        // pull request merges as a Git thinks a cherry-pick is still in progress.
        this.git.runGraceful(['cherry-pick', '--abort']);
        failedBranches.push(branchName);
      }
      // If we run with dry run mode, we reset the local target branch so that all dry-run
      // cherry-pick changes are discard. Changes are applied to the working tree and index.
      if (options.dryRun) {
        this.git.run(['reset', '--hard', `HEAD~${revisionCount}`]);
      }
    }
    return failedBranches;
  }

  /**
   * Fetches the given target branches. Also accepts a list of additional refspecs that
   * should be fetched. This is helpful as multiple slow fetches could be avoided.
   */
  protected fetchTargetBranches(names: string[], ...extraRefspecs: string[]) {
    const fetchRefspecs = names.map((targetBranch) => {
      const localTargetBranch = this.getLocalTargetBranchName(targetBranch);
      return `refs/heads/${targetBranch}:${localTargetBranch}`;
    });
    // Fetch all target branches with a single command. We don't want to fetch them
    // individually as that could cause an unnecessary slow-down.
    this.git.run([
      'fetch',
      '-q',
      '-f',
      this.git.getRepoGitUrl(),
      ...fetchRefspecs,
      ...extraRefspecs,
    ]);
  }

  /** Pushes the given target branches upstream. */
  protected pushTargetBranchesUpstream(names: string[]) {
    const pushRefspecs = names.map((targetBranch) => {
      const localTargetBranch = this.getLocalTargetBranchName(targetBranch);
      return `${localTargetBranch}:refs/heads/${targetBranch}`;
    });
    // Push all target branches with a single command if we don't run in dry-run mode.
    // We don't want to push them individually as that could cause an unnecessary slow-down.
    this.git.run(['push', '--atomic', this.git.getRepoGitUrl(), ...pushRefspecs]);
  }

  /** Asserts that given pull request could be merged into the given target branches. */
  protected async _assertMergeableOrThrow(
    {revisionRange}: PullRequest,
    targetBranches: string[],
  ): Promise<void> {
    const failedBranches = this.cherryPickIntoTargetBranches(revisionRange, targetBranches, {
      dryRun: true,
    });

    if (failedBranches.length) {
      throw new MergeConflictsFatalError(failedBranches);
    }
  }

  /** Creates a comment on the pull request to indicate that the PR has been merged. */
  protected async createMergeComment(
    pullRequest: PullRequest,
    targetBranches: string[],
  ): Promise<void> {
    /** The local branch names of the github targeted branches. */
    const banchesAndSha: [branchName: string, commitSha: string][] = targetBranches.map(
      (targetBranch) => {
        const localBranch = this.getLocalTargetBranchName(targetBranch);

        /** The SHA of the commit pushed to github which represents closing the PR. */
        const sha = this.git.run(['rev-parse', localBranch]).stdout.trim();
        return [targetBranch, sha];
      },
    );

    await this.git.github.issues.createComment({
      ...this.git.remoteParams,
      issue_number: pullRequest.prNumber,
      body:
        'This PR was merged into the repository. ' +
        'The changes were merged into the following branches:\n\n' +
        `${banchesAndSha.map(([branch, sha]) => `- ${branch}: ${sha}`).join('\n')}`,
    });
  }

  /**
   * Manually closes issues linked to a merged Pull Request.
   *
   * This function addresses the scenario where **GitHub's automatic issue closure feature is skipped**
   * because the PR's target branch is *not* the repository's main branch.
   *
   * It updates any open linked issues to a `closed` state with a `completed` reason.
   */
  protected async closeLinkedIssues({closingIssuesReferences}: PullRequest): Promise<void> {
    for (const {number: issue_number, state} of closingIssuesReferences) {
      if (state === 'CLOSED') {
        continue;
      }

      await this.git.github.issues.update({
        ...this.git.remoteParams,
        issue_number,
        state_reason: 'completed',
        state: 'closed',
      });
    }
  }
}
