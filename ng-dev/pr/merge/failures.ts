/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

/** Error class that indicates a fatal merge tool error that cannot be ignored. */
export class FatalMergeToolError extends Error {
  constructor(message: string) {
    super(message);
  }
}

export class UserAbortedMergeToolError extends FatalMergeToolError {
  constructor() {
    super('Tool exited due to user aborting merge attempt.');
  }
}

export class MismatchedTargetBranchFatalError extends FatalMergeToolError {
  constructor(allowedBranches: string[]) {
    super(
      `Pull request is set to wrong base branch. Please update the PR in the Github UI ` +
        `to one of the following branches: ${allowedBranches.join(', ')}.`,
    );
  }
}

export class UnsatisfiedBaseShaFatalError extends FatalMergeToolError {
  constructor() {
    super(
      `Pull request has not been rebased recently and could be bypassing CI checks. ` +
        `Please rebase the PR.`,
    );
  }
}

export class MergeConflictsFatalError extends FatalMergeToolError {
  constructor(public failedBranches: string[]) {
    super(
      `Cannot not merge pull request into the following branches due to merge ` +
        `conflicts: ${failedBranches.join(', ')}. Please rebase the PR or update the target label.`,
    );
  }
}

export class PullRequestValidationError extends FatalMergeToolError {
  constructor(public failure?: string) {
    super(failure ?? 'Tool exited as at least one pull request validation error was discovered.');
  }
}

export class MismatchedPullRequestHeadShaFatalError extends FatalMergeToolError {
  constructor(expectedSha: string, actualSha: string) {
    super(
      `Pull request head commit changed after it was validated. The pull request was ` +
        `validated at ${expectedSha}, but its head is now ${actualSha}. Merging would land ` +
        `commits that were never reviewed or checked. Please re-run the merge so the new head ` +
        `is validated.`,
    );
  }
}

export class ForbiddenPullRequestFilesFatalError extends FatalMergeToolError {
  constructor(public forbiddenPaths: string[]) {
    super(
      `Pull request commits touch forbidden paths under node_modules/: ` +
        `${forbiddenPaths.join(', ')}. Refusing to merge.`,
    );
  }
}

export class MismatchedPullRequestBaseFatalError extends FatalMergeToolError {
  constructor(baseSha: string, mergeBaseSha: string | null, githubTargetBranch: string) {
    super(
      mergeBaseSha
        ? `The base commit determined for the pull request (${baseSha}) does not match ` +
            `the merge base with "${githubTargetBranch}" (${mergeBaseSha}). ` +
            `Please ask the author to rebase the pull request onto "${githubTargetBranch}".`
        : `Could not determine a unique merge base between the pull request and ` +
            `"${githubTargetBranch}" matching ${baseSha}. ` +
            `Please ask the author to rebase the pull request onto "${githubTargetBranch}".`,
    );
  }
}

export class RebasedTreeMismatchFatalError extends FatalMergeToolError {
  constructor(headSha: string) {
    super(
      `Rebasing the pull request changed its content relative to the validated head ` +
        `commit (${headSha}). Please ask the author to rebase and squash any fixup commits ` +
        `locally before merging.`,
    );
  }
}
