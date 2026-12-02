/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'fs';
import {join, resolve} from 'path';
import semver from 'semver';

import {CommitFromGitLog, parseCommitFromGitLog} from '../../../commit-message/parse.js';
import {GitClient} from '../../../utils/git/git-client.js';
import {Log} from '../../../utils/logging.js';
import {
  getBranchPushMatcher,
  getMockGitClient,
  SandboxGitRepo,
  testTmpDir,
} from '../../../utils/testing/index.js';
import {ReleaseConfig} from '../../config/index.js';
import {ReleaseNotes, workspaceRelativeChangelogPath} from '../../notes/release-notes.js';
import {ActiveReleaseTrains} from '../../versioning/active-release-trains.js';
import {
  buildExitGateNpmrcContent,
  createExitGateManifest,
  ExitGateCommand,
  getExitGateArRegistryUrl,
} from '../../versioning/exit-gate.js';
import {createExperimentalSemver} from '../../versioning/experimental-versions.js';
import {NpmCommand} from '../../versioning/npm-command.js';
import {ReleaseTrain} from '../../versioning/release-trains.js';
import {actions} from '../actions/index.js';
import {FatalReleaseActionError, StageOnlySuccessError} from '../actions-error.js';
import {githubReleaseBodyLimit} from '../constants.js';
import {DelegateTestAction} from './delegate-test-action.js';
import {getTestConfigurationsForAction, testReleasePackages} from './test-utils/action-mocks.js';
import {expectGithubApiRequests} from './test-utils/staging-test.js';
import {
  changelogPattern,
  fakeNpmPackageQueryRequest,
  parse,
  setupReleaseActionForTesting,
  writePackageJson,
} from './test-utils/test-utils.js';

describe('common release action logic', () => {
  const baseReleaseTrains = new ActiveReleaseTrains({
    exceptionalMinor: null,
    releaseCandidate: null,
    next: new ReleaseTrain('master', parse('10.1.0-next.0')),
    latest: new ReleaseTrain('10.0.x', parse('10.0.1')),
  });

  describe('version computation', () => {
    it('should not modify release train versions and cause invalid other actions', async () => {
      const testReleaseTrain = new ActiveReleaseTrains({
        exceptionalMinor: null,
        releaseCandidate: new ReleaseTrain('10.1.x', parse('10.1.0-next.3')),
        next: new ReleaseTrain('master', parse('10.2.0-next.0')),
        latest: new ReleaseTrain('10.0.x', parse('10.0.1')),
      });

      const {releaseConfig, githubConfig} = getTestConfigurationsForAction();
      const gitClient = getMockGitClient(githubConfig, /* useSandboxGitClient */ false);
      const descriptions: string[] = [];

      // Fake the NPM package request as otherwise the test would rely on `npmjs.org`.
      fakeNpmPackageQueryRequest(releaseConfig.representativeNpmPackage, {'dist-tags': {}});

      for (const actionCtor of actions) {
        if (await actionCtor.isActive(testReleaseTrain, releaseConfig)) {
          const action = new actionCtor(testReleaseTrain, gitClient, releaseConfig, testTmpDir);
          descriptions.push(await action.getDescription());
        }
      }

      expect(descriptions).toEqual([
        `Cut a first release-candidate for the "10.1.x" branch (v10.1.0-rc.0).`,
        `Cut a new patch release for the "10.0.x" branch (v10.0.2).`,
        `Cut a new pre-release for the "10.1.x" branch (v10.1.0-next.4).`,
        `Configure the "master" branch to be released as major (v11.0.0-next.0).`,
        `Cut a new release for an active LTS branch (0 active).`,
      ]);
    });

    it('should properly show descriptions when a major is in RC-phase', async () => {
      const testReleaseTrain = new ActiveReleaseTrains({
        exceptionalMinor: null,
        releaseCandidate: new ReleaseTrain('15.0.x', parse('15.0.0-rc.1')),
        next: new ReleaseTrain('main', parse('15.1.0-next.0')),
        latest: new ReleaseTrain('14.3.x', parse('14.3.1')),
      });

      const {releaseConfig, githubConfig} = getTestConfigurationsForAction();
      const gitClient = getMockGitClient(githubConfig, /* useSandboxGitClient */ false);
      const descriptions: string[] = [];

      // Fake the NPM package request as otherwise the test would rely on `npmjs.org`.
      fakeNpmPackageQueryRequest(releaseConfig.representativeNpmPackage, {'dist-tags': {}});

      for (const actionCtor of actions) {
        if (await actionCtor.isActive(testReleaseTrain, releaseConfig)) {
          const action = new actionCtor(testReleaseTrain, gitClient, releaseConfig, testTmpDir);
          descriptions.push(await action.getDescription());
        }
      }

      expect(descriptions).toEqual([
        'Cut a stable release for the "15.0.x" branch — published as `@next` (v15.0.0).',
        'Cut a new patch release for the "14.3.x" branch (v14.3.2).',
        `Cut a new pre-release for the "15.0.x" branch (v15.0.0-rc.2).`,
        `Configure the "main" branch to be released as major (v16.0.0-next.0).`,
        `Prepare an exceptional minor based on the existing "14.3.x" branch (14.4.x).`,
        `Cut a new release for an active LTS branch (0 active).`,
      ]);
    });

    it('should show actions when an exceptional minor is in-progress', async () => {
      const testReleaseTrain = new ActiveReleaseTrains({
        latest: new ReleaseTrain('14.3.x', parse('14.3.1')),
        exceptionalMinor: new ReleaseTrain('14.4.x', parse('14.4.0-next.0')),
        releaseCandidate: new ReleaseTrain('15.0.x', parse('15.0.0-rc.1')),
        next: new ReleaseTrain('main', parse('15.1.0-next.0')),
      });

      const {releaseConfig, githubConfig} = getTestConfigurationsForAction();
      const gitClient = getMockGitClient(githubConfig, /* useSandboxGitClient */ false);
      const descriptions: string[] = [];

      // Fake the NPM package request as otherwise the test would rely on `npmjs.org`.
      fakeNpmPackageQueryRequest(releaseConfig.representativeNpmPackage, {'dist-tags': {}});

      for (const actionCtor of actions) {
        if (await actionCtor.isActive(testReleaseTrain, releaseConfig)) {
          const action = new actionCtor(testReleaseTrain, gitClient, releaseConfig, testTmpDir);
          descriptions.push(await action.getDescription());
        }
      }

      expect(descriptions).toEqual([
        `Exceptional Minor: Cut a first release-candidate for the "14.4.x" branch (v14.4.0-rc.0).`,
        `Exceptional Minor: Cut a new pre-release for the "14.4.x" branch (v14.4.0-next.0).`,
        'Cut a new patch release for the "14.3.x" branch (v14.3.2).',
        `Cut a new pre-release for the "15.0.x" branch (v15.0.0-rc.2).`,
        `Configure the "main" branch to be released as major (v16.0.0-next.0).`,
        `Cut a new release for an active LTS branch (0 active).`,
      ]);
    });

    it('should show actions when an exceptional minor is ready for becoming "stable"', async () => {
      const testReleaseTrain = new ActiveReleaseTrains({
        latest: new ReleaseTrain('14.3.x', parse('14.3.1')),
        exceptionalMinor: new ReleaseTrain('14.4.x', parse('14.4.0-rc.3')),
        releaseCandidate: new ReleaseTrain('15.0.x', parse('15.0.0-rc.1')),
        next: new ReleaseTrain('main', parse('15.1.0-next.0')),
      });

      const {releaseConfig, githubConfig} = getTestConfigurationsForAction();
      const gitClient = getMockGitClient(githubConfig, /* useSandboxGitClient */ false);
      const descriptions: string[] = [];

      // Fake the NPM package request as otherwise the test would rely on `npmjs.org`.
      fakeNpmPackageQueryRequest(releaseConfig.representativeNpmPackage, {'dist-tags': {}});

      for (const actionCtor of actions) {
        if (await actionCtor.isActive(testReleaseTrain, releaseConfig)) {
          const action = new actionCtor(testReleaseTrain, gitClient, releaseConfig, testTmpDir);
          descriptions.push(await action.getDescription());
        }
      }

      expect(descriptions).toEqual([
        `Exceptional Minor: Cut a new pre-release for the "14.4.x" branch (v14.4.0-rc.4).`,
        `Cut a stable release for the "14.4.x" branch — published as \`@latest\` (v14.4.0).`,
        'Cut a new patch release for the "14.3.x" branch (v14.3.2).',
        `Cut a new pre-release for the "15.0.x" branch (v15.0.0-rc.2).`,
        `Configure the "main" branch to be released as major (v16.0.0-next.0).`,
        `Cut a new release for an active LTS branch (0 active).`,
      ]);
    });
  });

  describe('publishing', () => {
    it('should support a custom NPM registry', async () => {
      const {repo, instance, releaseConfig, builtPackagesWithInfo} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const customRegistryUrl = 'https://custom-npm-registry.google.com';

      repo
        .expectBranchRequest(branchName, {
          sha: 'STAGING_SHA',
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, 'STAGING_SHA')
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      // Set up a custom NPM registry.
      releaseConfig.publishRegistry = customRegistryUrl;

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      expect(NpmCommand.publish).toHaveBeenCalledTimes(testReleasePackages.length);

      for (const pkg of testReleasePackages) {
        expect(NpmCommand.publish).toHaveBeenCalledWith(
          `${testTmpDir}/dist/${pkg.name}`,
          'latest',
          customRegistryUrl,
        );
      }
    });

    it('should deprecate packages if configured', async () => {
      const {repo, instance, releaseConfig, builtPackagesWithInfo} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();

      repo
        .expectBranchRequest(branchName, {
          sha: 'STAGING_SHA',
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, 'STAGING_SHA')
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      expect(NpmCommand.deprecate).toHaveBeenCalledTimes(1);
      expect(NpmCommand.deprecate).toHaveBeenCalledWith(
        '@deprecated/somepkg',
        '>=9.0.0',
        'Use @angular/pkg2',
        undefined,
      );
    });

    function writeBuiltPackageJsonFiles(
      projectDir: string,
      packages: Array<{name: string; outputPath: string; experimental?: boolean}>,
      releaseVersion: semver.SemVer,
    ) {
      const experimentalVersion = createExperimentalSemver(releaseVersion).format();
      for (const pkg of packages) {
        const pkgDir = resolve(projectDir, pkg.outputPath);
        mkdirSync(pkgDir, {recursive: true});
        const pkgVersion = pkg.experimental ? experimentalVersion : releaseVersion.format();
        writeFileSync(
          join(pkgDir, 'package.json'),
          JSON.stringify({name: pkg.name, version: pkgVersion}),
        );
      }
    }

    it('should publish via OSS Exit Gate when exitGate is configured', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      writeBuiltPackageJsonFiles(projectDir, builtPackagesWithInfo, version);

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      const getAccessTokenSpy = spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo(
        'fake-adc-token',
      );

      let capturedTempDir: string | undefined;
      let capturedNpmrcContent: string | undefined;
      (NpmCommand.publish as jasmine.Spy).and.callFake(
        async (_pkgPath: string, _distTag: string, _registry: string, cwd?: string) => {
          capturedTempDir = cwd;
          if (cwd !== undefined && capturedNpmrcContent === undefined) {
            capturedNpmrcContent = readFileSync(join(cwd, 'ar.npmrc'), 'utf8');
          }
        },
      );

      let capturedManifestContent: string | undefined;
      const uploadManifestSpy = spyOn(ExitGateCommand, 'uploadManifest').and.callFake(
        async (localPath: string, _projectName: string, manifestFileName: string) => {
          capturedManifestContent = readFileSync(localPath, 'utf8');
          return `gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/${manifestFileName}`;
        },
      );

      const logWarnSpy = spyOn(Log, 'warn');
      const logInfoSpy = spyOn(Log, 'info');

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      expect(getAccessTokenSpy).toHaveBeenCalledOnceWith({useApplicationDefault: true});

      expect(capturedTempDir).toBeDefined();
      expect(capturedNpmrcContent).toBe(buildExitGateNpmrcContent('angular', 'EXIT_GATE_AR_TOKEN'));

      const expectedArRegistryUrl = getExitGateArRegistryUrl('angular');
      const expectedEnvMatcher = jasmine.objectContaining({
        NPM_CONFIG_USERCONFIG: join(capturedTempDir!, 'ar.npmrc'),
        NPM_CONFIG_GLOBALCONFIG: join(capturedTempDir!, 'empty.npmrc'),
        NPM_CONFIG_CACHE: join(capturedTempDir!, 'npm-cache'),
        NPM_CONFIG_PROVENANCE: 'false',
        EXIT_GATE_AR_TOKEN: 'fake-adc-token',
      });
      const experimentalVersion = createExperimentalSemver(version).format();

      expect(NpmCommand.checkVersionExists).toHaveBeenCalledTimes(testReleasePackages.length);
      expect(NpmCommand.publish).toHaveBeenCalledTimes(testReleasePackages.length);
      for (const pkg of testReleasePackages) {
        const expectedVersion = pkg.experimental ? experimentalVersion : version.format();
        expect(NpmCommand.checkVersionExists).toHaveBeenCalledWith(
          pkg.name,
          expectedVersion,
          expectedArRegistryUrl,
          capturedTempDir,
          expectedEnvMatcher,
        );
        expect(NpmCommand.publish).toHaveBeenCalledWith(
          resolve(testTmpDir, `${testTmpDir}/dist/${pkg.name}`),
          'latest',
          expectedArRegistryUrl,
          capturedTempDir,
          expectedEnvMatcher,
        );
      }

      expect(uploadManifestSpy).toHaveBeenCalledTimes(1);
      const [uploadedLocalPath, uploadedProjectName, uploadedFileName, uploadedOptions] =
        uploadManifestSpy.calls.mostRecent().args;
      expect(uploadedProjectName).toBe('angular');
      expect(uploadedFileName).toMatch(/^manifest-10\.1\.0-next\.0-deadbeef-\d+\.json$/);
      expect(uploadedLocalPath).toBe(join(capturedTempDir!, uploadedFileName));
      expect(uploadedOptions).toEqual({accessToken: 'fake-adc-token'});
      expect(JSON.parse(capturedManifestContent!)).toEqual(
        createExitGateManifest(
          'latest',
          testReleasePackages.map((pkg) => ({
            name: pkg.name,
            version: pkg.experimental ? experimentalVersion : version.format(),
          })),
        ),
      );

      expect(NpmCommand.deprecate).not.toHaveBeenCalled();
      expect(logWarnSpy).toHaveBeenCalledWith(
        jasmine.stringContaining('OSS Exit Gate does not support "npm deprecate"'),
      );
      expect(logWarnSpy).toHaveBeenCalledWith(
        jasmine.stringContaining('npm deprecate "@deprecated/somepkg@>=9.0.0" "Use @angular/pkg2"'),
      );
      expect(logInfoSpy).toHaveBeenCalledWith(
        jasmine.stringContaining('triggered asynchronously via OSS Exit Gate'),
      );

      // Temporary directory containing ar.npmrc and manifest must be cleaned up.
      expect(existsSync(capturedTempDir!)).toBe(false);
    });

    it('should reuse already-staged packages in Artifact Registry and include them in the manifest', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      writeBuiltPackageJsonFiles(projectDir, builtPackagesWithInfo, version);

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo('fake-adc-token');
      (NpmCommand.checkVersionExists as jasmine.Spy).and.callFake(
        async (pkgName: string) => pkgName === '@angular/pkg1',
      );

      let capturedManifestContent: string | undefined;
      spyOn(ExitGateCommand, 'uploadManifest').and.callFake(
        async (localPath: string, _projectName: string, manifestFileName: string) => {
          capturedManifestContent = readFileSync(localPath, 'utf8');
          return `gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/${manifestFileName}`;
        },
      );

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      // @angular/pkg1 is already staged in AR so only the remaining 3 packages are published.
      expect(NpmCommand.publish).toHaveBeenCalledTimes(testReleasePackages.length - 1);
      expect(NpmCommand.publish).not.toHaveBeenCalledWith(
        resolve(projectDir, `${testTmpDir}/dist/@angular/pkg1`),
        jasmine.any(String),
        jasmine.any(String),
        jasmine.any(String),
        jasmine.anything(),
      );

      // All packages (including the reused @angular/pkg1) must be listed in publishing_groups.
      const experimentalVersion = createExperimentalSemver(version).format();
      expect(JSON.parse(capturedManifestContent!)).toEqual(
        createExitGateManifest(
          'latest',
          testReleasePackages.map((pkg) => ({
            name: pkg.name,
            version: pkg.experimental ? experimentalVersion : version.format(),
          })),
        ),
      );
    });

    it('should strip ambient npm_config_* env vars and force NPM_CONFIG_PROVENANCE=false in Exit Gate mode', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      writeBuiltPackageJsonFiles(projectDir, builtPackagesWithInfo, version);

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo('fake-adc-token');
      spyOn(ExitGateCommand, 'uploadManifest').and.resolveTo('gs://fake/manifest.json');

      const savedEnv = {
        NPM_CONFIG_PROVENANCE: process.env['NPM_CONFIG_PROVENANCE'],
        NPM_CONFIG_REGISTRY: process.env['NPM_CONFIG_REGISTRY'],
        npm_config_userconfig: process.env['npm_config_userconfig'],
      };
      process.env['NPM_CONFIG_PROVENANCE'] = 'true';
      process.env['NPM_CONFIG_REGISTRY'] = 'https://evil-override.example.com/';
      process.env['npm_config_userconfig'] = '/tmp/ambient/.npmrc';

      let capturedEnv: NodeJS.ProcessEnv | undefined;
      (NpmCommand.publish as jasmine.Spy).and.callFake(
        async (
          _pkgPath: string,
          _distTag: string,
          _registry: string,
          _cwd?: string,
          env?: NodeJS.ProcessEnv,
        ) => {
          capturedEnv = env;
        },
      );

      try {
        await instance.testPublish(
          builtPackagesWithInfo,
          version,
          branchName,
          'BEFORE_STAGING_SHA',
          'latest',
        );

        expect(capturedEnv).toBeDefined();
        expect(capturedEnv!['NPM_CONFIG_PROVENANCE']).toBe('false');
        expect(capturedEnv!['NPM_CONFIG_REGISTRY']).toBeUndefined();
        expect(capturedEnv!['npm_config_userconfig']).toBeUndefined();
        expect(capturedEnv!['NPM_CONFIG_USERCONFIG']).toMatch(/ar\.npmrc$/);
        expect(capturedEnv!['NPM_CONFIG_GLOBALCONFIG']).toMatch(/empty\.npmrc$/);
        // Original process.env must remain untouched.
        expect(process.env['NPM_CONFIG_PROVENANCE']).toBe('true');
        expect(process.env['npm_config_userconfig']).toBe('/tmp/ambient/.npmrc');
      } finally {
        for (const [key, value] of Object.entries(savedEnv)) {
          if (value !== undefined) {
            process.env[key] = value;
          } else {
            delete process.env[key];
          }
        }
      }
    });

    it('should resolve relative package outputPath against projectDir in Exit Gate mode', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo('fake-adc-token');
      spyOn(ExitGateCommand, 'uploadManifest').and.resolveTo('gs://fake/manifest.json');

      const relativeBuiltPackages = [
        {
          ...builtPackagesWithInfo[0],
          outputPath: './dist/relative-pkg',
        },
      ];
      writeBuiltPackageJsonFiles(projectDir, relativeBuiltPackages, version);

      await instance.testPublish(
        relativeBuiltPackages,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      expect(NpmCommand.publish).toHaveBeenCalledOnceWith(
        resolve(projectDir, './dist/relative-pkg'),
        'latest',
        getExitGateArRegistryUrl('angular'),
        jasmine.any(String),
        jasmine.objectContaining({
          EXIT_GATE_AR_TOKEN: 'fake-adc-token',
          NPM_CONFIG_PROVENANCE: 'false',
        }),
      );
    });

    it('should log a formatted error and throw FatalReleaseActionError if getAccessToken fails', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      writeBuiltPackageJsonFiles(projectDir, builtPackagesWithInfo, version);

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      spyOn(ExitGateCommand, 'getAccessToken').and.rejectWith(
        new Error(
          'Failed to obtain GCP access token via "gcloud auth application-default print-access-token" (code: 1).',
        ),
      );
      const uploadManifestSpy = spyOn(ExitGateCommand, 'uploadManifest');
      const logErrorSpy = spyOn(Log, 'error');

      await expectAsync(
        instance.testPublish(
          builtPackagesWithInfo,
          version,
          branchName,
          'BEFORE_STAGING_SHA',
          'latest',
        ),
      ).toBeRejectedWithError(FatalReleaseActionError);

      expect(NpmCommand.checkVersionExists).not.toHaveBeenCalled();
      expect(NpmCommand.publish).not.toHaveBeenCalled();
      expect(uploadManifestSpy).not.toHaveBeenCalled();
      expect(logErrorSpy).toHaveBeenCalledWith(
        'Failed to obtain GCP access token via "gcloud auth application-default print-access-token" (code: 1).',
      );
      expect(logErrorSpy).toHaveBeenCalledWith(
        jasmine.stringContaining(
          'An error occurred while obtaining a Google Cloud ADC access token',
        ),
      );
      for (const callArgs of logErrorSpy.calls.allArgs()) {
        for (const arg of callArgs) {
          expect(arg instanceof Error).toBe(false);
        }
      }
    });

    it('should clean up temp directory, redact token, and throw FatalReleaseActionError if AR staging fails', async () => {
      const {repo, instance, releaseConfig, projectDir, builtPackagesWithInfo} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();
      const releaseSha = 'deadbeef1234567890abcdef1234567890abcdef';

      writeBuiltPackageJsonFiles(projectDir, builtPackagesWithInfo, version);

      repo
        .expectBranchRequest(branchName, {
          sha: releaseSha,
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, releaseSha)
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      releaseConfig.exitGate = {projectName: 'angular'};

      spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo('fake-adc-token');
      const uploadManifestSpy = spyOn(ExitGateCommand, 'uploadManifest').and.resolveTo('gs://fake');
      const logErrorSpy = spyOn(Log, 'error');

      let capturedTempDir: string | undefined;
      (NpmCommand.publish as jasmine.Spy).and.callFake(
        async (_pkgPath: string, _distTag: string, _registry: string, cwd?: string) => {
          capturedTempDir = cwd;
          throw new Error('AR publish failed with fake-adc-token');
        },
      );

      await expectAsync(
        instance.testPublish(
          builtPackagesWithInfo,
          version,
          branchName,
          'BEFORE_STAGING_SHA',
          'latest',
        ),
      ).toBeRejectedWithError(FatalReleaseActionError);

      expect(uploadManifestSpy).not.toHaveBeenCalled();
      expect(capturedTempDir).toBeDefined();
      expect(existsSync(capturedTempDir!)).toBe(false);
      expect(logErrorSpy).toHaveBeenCalledWith(jasmine.stringContaining('[REDACTED]'));
      for (const callArgs of logErrorSpy.calls.allArgs()) {
        expect(callArgs.map(String).join(' ')).not.toContain('fake-adc-token');
      }
    });

    it('should capture release notes in release entry', async () => {
      const {repo, instance, githubConfig, builtPackagesWithInfo} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
        {useSandboxGitClient: true},
      );
      const {version, branchName} = baseReleaseTrains.next;
      const tagName = version.format();

      SandboxGitRepo.withInitialCommit(githubConfig)
        .createTagForHead('startTagForNotes')
        .commit('feat(test): first commit')
        .commit('feat(test): second commit');

      repo
        .expectBranchRequest(branchName, {
          sha: 'STAGING_SHA',
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, 'STAGING_SHA')
        .expectReleaseToBeCreated(
          version.toString(),
          tagName,
          true,
          changelogPattern`
            ### test
            | Commit | Description |
            | -- | -- |
            | <..> | first commit |
            | <..> | second commit |
          `,
        );

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
        'startTagForNotes',
      );
    });

    it('should not allow for arbitrary edits to be made during changelog edit prompt', async () => {
      const {repo, fork, instance, githubConfig, promptConfirmSpy} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
        {useSandboxGitClient: true},
      );
      const {version, branchName} = baseReleaseTrains.next;

      spyOn(Log, 'error');

      let promptResolveFn: ((value: boolean) => void) | null = null;
      const promptPromise = new Promise<boolean>(
        (resolve) => (promptResolveFn = resolve),
      ) as unknown as Promise<boolean> & {cancel: () => void};
      promptConfirmSpy.and.returnValue(promptPromise);

      const testFile = join(testTmpDir, 'some-file.txt');
      const git =
        SandboxGitRepo.withInitialCommit(githubConfig).createTagForHead('0.0.0-compare-base');

      writeFileSync(testFile, 'content');
      git.commit('feat(test): first commit');

      repo
        .expectBranchRequest(branchName, {
          sha: 'STAGING_SHA',
          commit: {message: `release: cut the v${version} release`},
        })
        .expectCommitStatusCheck('STAGING_SHA', 'success')
        .expectFindForkRequest(fork)
        .expectPullRequestToBeCreated(branchName, fork, 'release-stage-10.1.0-next.0', 10);

      fork.expectBranchRequest('release-stage-10.1.0-next.0');

      const stagingPromise = instance.testStagingWithBuild(
        version,
        branchName,
        parse('0.0.0-compare-base'),
      );

      // Before confirming that we are good with the changelog changes, modify
      // an unrelated file. This should trigger a release action fatal error.
      writeFileSync(testFile, 'change content');
      promptResolveFn!(true);

      await expectAsync(stagingPromise).toBeRejected();

      expect(Log.error).toHaveBeenCalledWith(
        jasmine.stringContaining(
          'Unrelated changes have been made as part of the changelog editing',
        ),
      );
    });

    it('should link to the changelog in the release entry if notes are too large', async () => {
      const {repo, instance, gitClient, builtPackagesWithInfo, releaseConfig} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.latest;
      const tagName = version.format();
      const testCommit = parseCommitFromGitLog('fix(test): test');
      const exceedingText = Array.from(new Array(githubReleaseBodyLimit), () => '#').join('');

      // Note: We cannot directly parse our commit with characters as much as the Github
      // release body limit because the parser does breaks for such unrealistic commit
      // messages. We manually update the commit to contain as much text so that
      // the release notes generation would exceed the Github release body limit.
      // This is faster and simpler than generating actual commits to simulate a case
      // where the API character limit from Github is reached.
      testCommit.subject = exceedingText;

      spyOn(ReleaseNotes, 'forRange').and.callFake(
        async () => new MockReleaseNotes(releaseConfig, version, [testCommit], gitClient),
      );

      repo
        .expectBranchRequest(branchName, {
          sha: 'STAGING_SHA',
          parents: [{sha: 'BEFORE_STAGING_SHA'}],
          commit: {message: `release: cut the v${version} release`},
        })
        .expectTagToBeCreated(tagName, 'STAGING_SHA')
        .expectReleaseToBeCreated(
          version.toString(),
          tagName,
          true,
          changelogPattern`
            Release notes are too large to be captured here. [View all changes here](https://github.com/angular/dev-infra-test/blob/v10.0.1/CHANGELOG.md#10.0.1).
          `,
        );

      await instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );
    });

    it('should allow for re-trying when GitHub API is not reflecting latest commit', async () => {
      const {repo, instance, builtPackagesWithInfo, promptConfirmSpy} =
        setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains);
      const {version, branchName} = baseReleaseTrains.latest;
      const tagName = version.format();

      repo
        .expectBranchRequest(branchName, {
          sha: 'THE_ONE_BEFORE_STAGING_SHA',
          parents: [{sha: 'bla'}],
          commit: {message: `build: some other change`},
        })
        .expectTagToBeCreated(tagName, 'STAGING_SHA')
        .expectReleaseToBeCreated(version.toString(), tagName, true);

      spyOn(Log, 'error');

      const promptPending = withResolverPromise<void>();
      const promptResolveFns: Array<(val: boolean) => void> = [];
      promptConfirmSpy.and.callFake(() => {
        promptPending.resolve();
        return new Promise<boolean>((resolve) => promptResolveFns.push(resolve));
      });

      const publishProcess = instance.testPublish(
        builtPackagesWithInfo,
        version,
        branchName,
        'BEFORE_STAGING_SHA',
        'latest',
      );

      // Wait for re-try prompt.
      await promptPending.promise;

      // Re-mock the branch request, with the correct info now.
      repo.expectBranchRequest(branchName, {
        sha: 'STAGING_SHA',
        parents: [{sha: 'BEFORE_STAGING_SHA'}],
        commit: {message: `release: cut the v${version} release`},
      });

      // Reset logs to see if we pass gracefully then.
      (Log.error as unknown as jasmine.Spy).calls.reset();

      // Kick off the re-try.
      promptResolveFns.shift()!(true);

      // See if it completes now, without errors.
      expect(Log.error).toHaveBeenCalledTimes(0);

      // Ensure publish finishes completely and gracefully.
      await publishProcess;
    });

    it('should ensure that no new changes have landed after release staging has started', async () => {
      const {repo, instance, builtPackagesWithInfo} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );
      const {version, branchName} = baseReleaseTrains.latest;

      repo.expectBranchRequest(branchName, {
        sha: 'STAGING_SHA',
        parents: [{sha: 'THE_ONE_BEFORE_STAGING_SHA'}],
        commit: {message: `release: cut the v${version} release`},
      });

      spyOn(Log, 'error');

      await expectAsync(
        instance.testPublish(
          builtPackagesWithInfo,
          version,
          branchName,
          'BEFORE_STAGING_SHA',
          'latest',
        ),
      ).toBeRejected();

      expect(Log.error).toHaveBeenCalledTimes(2);
      expect(Log.error).toHaveBeenCalledWith(
        jasmine.stringMatching('additional commits have landed while staging the release'),
      );
      expect(Log.error).toHaveBeenCalledWith(
        jasmine.stringMatching('revert the bump commit and retry, or cut a new version on top'),
      );
    });

    it('should ensure that the release output has not been modified during staging', async () => {
      const action = setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains, {
        stubBuiltPackageOutputChecks: false,
      });
      const {version, branchName} = baseReleaseTrains.latest;

      await writePackageJson('@angular/pkg1', '10.0.1');
      await writePackageJson('@angular/pkg2', '10.0.1');
      await writePackageJson('@experimental/somepkg', '0.1000.1');
      await writePackageJson('@deprecated/somepkg', '10.0.1');

      await expectGithubApiRequests(action, branchName, version.format(), {
        withCherryPicking: false,
        willShowAsLatestOnGitHub: true,
      });

      spyOn(Log, 'error');

      const {builtPackagesWithInfo} = await action.instance.testStagingWithBuild(
        version,
        branchName,
        parse('0.0.0-compare-base'),
      );

      // We built the release packages and the release tool hashed the contents.
      // Now we modify the release output and expect the tool to abort.
      await writePackageJson('@angular/pkg1', '0.0.0-accidentally-modified');

      await expectAsync(
        action.instance.testPublish(
          builtPackagesWithInfo,
          version,
          branchName,
          'PRE_STAGING_SHA',
          'latest',
        ),
      ).toBeRejected();

      expect(Log.error).toHaveBeenCalledTimes(2);
      expect(Log.error).toHaveBeenCalledWith(
        jasmine.stringMatching(' Release output has been modified locally since it was built'),
      );
    });
  });

  describe('changelog cherry-picking', () => {
    const {version, branchName} = baseReleaseTrains.latest;
    const forkBranchName = `changelog-cherry-pick-${version}`;

    it('should prepend the changelog to the next branch', async () => {
      const {repo, fork, instance, projectDir} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );

      // Expect the changelog to be fetched and return a fake changelog to test that
      // it is properly appended. Also expect a pull request to be created in the fork.
      repo
        .expectFindForkRequest(fork)
        .expectPullRequestToBeCreated('master', fork, forkBranchName, 200)
        .expectPullRequestMergeCheck(200, false)
        .expectPullRequestMerge(200);

      // Simulate that the fork branch name is available.
      fork.expectBranchRequest(forkBranchName);

      await instance.testCherryPickWithPullRequest(version, branchName);

      const changelogContent = readFileSync(
        join(projectDir, workspaceRelativeChangelogPath),
        'utf8',
      );
      expect(changelogContent).toMatch(changelogPattern`
        # 10.0.1 <..>
        No user facing changes in this release

        <!-- CHANGELOG SPLIT MARKER -->

        <a name="0.0.0"></a>
        Existing changelog
      `);
    });

    it('should be possible to complete when pull request is merged manually', async () => {
      const {repo, fork, instance, gitClient} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );

      repo
        .expectFindForkRequest(fork)
        .expectPullRequestToBeCreated('master', fork, forkBranchName, 200)
        .expectPullRequestMergeCheck(200, true);

      // Simulate that the fork branch name is available.
      fork.expectBranchRequest(forkBranchName);

      await instance.testCherryPickWithPullRequest(version, branchName);

      expect(gitClient.pushed.length).toBe(1);
    });

    it('should push changes to a fork for creating a pull request', async () => {
      const {repo, fork, instance, gitClient} = setupReleaseActionForTesting(
        DelegateTestAction,
        baseReleaseTrains,
      );

      // Expect the changelog to be fetched and return a fake changelog to test that
      // it is properly appended. Also expect a pull request to be created in the fork.
      repo
        .expectFindForkRequest(fork)
        .expectPullRequestToBeCreated('master', fork, forkBranchName, 200)
        .expectPullRequestMergeCheck(200, false)
        .expectPullRequestMerge(200);

      // Simulate that the fork branch name is available.
      fork.expectBranchRequest(forkBranchName);

      await instance.testCherryPickWithPullRequest(version, branchName);

      expect(gitClient.pushed.length).toBe(1);
      expect(gitClient.pushed[0]).toEqual(
        getBranchPushMatcher({
          targetBranch: forkBranchName,
          targetRepo: fork,
          baseBranch: 'master',
          baseRepo: repo,
          expectedCommits: [
            {
              message: `docs: release notes for the v${version} release`,
              files: ['CHANGELOG.md'],
            },
          ],
        }),
      );
    });
  });

  describe('stage-only mode', () => {
    it('should throw StageOnlySuccessError and clean up output directories', async () => {
      const action = setupReleaseActionForTesting(DelegateTestAction, baseReleaseTrains, {
        stageOnly: true,
        useSandboxGitClient: true,
      });
      const {version, branchName} = baseReleaseTrains.next;
      const expectedStagingForkBranch = `release-stage-${version.format()}`;

      const git = SandboxGitRepo.withInitialCommit(action.githubConfig).createTagForHead(
        '0.0.0-compare-base',
      );
      git.commit('feat(test): first commit');

      // Mock only the staging API requests (exclude merge/publish)
      action.repo
        .expectBranchRequest(branchName, {sha: 'PRE_STAGING_SHA'})
        .expectCommitStatusCheck('PRE_STAGING_SHA', 'success')
        .expectFindForkRequest(action.fork)
        .expectPullRequestToBeCreated(branchName, action.fork, expectedStagingForkBranch, 200);

      action.fork.expectBranchRequest(expectedStagingForkBranch);

      // We need to simulate that we have built packages and they exist on disk.
      // After staging succeeds, they should be cleaned up.
      // Let's create dummy package output files/directories.
      for (const pkg of action.builtPackagesWithInfo) {
        await writePackageJson(pkg.name, version.format());
        expect(existsSync(pkg.outputPath)).toBe(true);
      }

      const stagePromise = action.instance.testStagingWithBuild(
        version,
        branchName,
        parse('0.0.0-compare-base'),
      );

      // Confirm changelog changes
      action.promptConfirmSpy.and.returnValue(Promise.resolve(true));

      await expectAsync(stagePromise).toBeRejectedWithError(
        StageOnlySuccessError,
        'Stage-only phase completed successfully.',
      );

      // Verify they are cleaned up
      for (const pkg of action.builtPackagesWithInfo) {
        expect(existsSync(pkg.outputPath)).toBe(false);
      }
    });
  });
});

/** Mock class for `ReleaseNotes` which accepts a list of in-memory commit objects. */
class MockReleaseNotes extends ReleaseNotes {
  constructor(
    releaseConfig: ReleaseConfig,
    version: semver.SemVer,
    commits: CommitFromGitLog[],
    git: GitClient,
  ) {
    const ngDevConfig = {
      release: releaseConfig,
      __isNgDevConfigObject: true,
    };

    super(ngDevConfig, version, commits, git);
  }
}

// Polyfill for `Promise.withResolvers`.
function withResolverPromise<T>(): {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (v: unknown) => void;
} {
  let resolve!: (v: T) => void;
  let reject!: (v: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}
