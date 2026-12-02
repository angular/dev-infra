/**
 * @license
 * Copyright Google LLC
 *
 * Use of this source code is governed by an MIT-style license that can be
 * found in the LICENSE file at https://angular.io/license
 */

import {resolve} from 'node:path';

import {ChildProcess} from '../../../utils/child-process.js';
import {Log} from '../../../utils/logging.js';
import {
  ALLOWED_NPM_DIST_TAG_REGEX,
  assertValidExitGateProject,
  assertValidNpmDistTag,
  buildExitGateNpmrcContent,
  buildIsolatedNpmEnv,
  createExitGateManifest,
  createManifestFileName,
  EXIT_GATE_AR_HOST,
  EXIT_GATE_AR_LOCATION,
  EXIT_GATE_GCP_PROJECT,
  EXIT_GATE_MANIFEST_BUCKET,
  EXIT_GATE_PROJECT_NAME_REGEX,
  ExitGateCommand,
  getExitGateArRegistryUrl,
  getExitGateArRepositoryName,
  getExitGateManifestGcsUri,
  PUBLIC_NPM_REGISTRY_URL,
} from '../exit-gate.js';

describe('OSS Exit Gate helpers', () => {
  describe('constants', () => {
    it('should export expected Exit Gate constants and regexes', () => {
      expect(EXIT_GATE_GCP_PROJECT).toBe('oss-exit-gate-prod');
      expect(EXIT_GATE_AR_LOCATION).toBe('us');
      expect(EXIT_GATE_AR_HOST).toBe('us-npm.pkg.dev');
      expect(EXIT_GATE_MANIFEST_BUCKET).toBe('oss-exit-gate-prod-projects-bucket');
      expect(PUBLIC_NPM_REGISTRY_URL).toBe('https://registry.npmjs.org/');
      expect(EXIT_GATE_PROJECT_NAME_REGEX).toBeInstanceOf(RegExp);
      expect(ALLOWED_NPM_DIST_TAG_REGEX).toBeInstanceOf(RegExp);
    });
  });

  describe('assertValidExitGateProject', () => {
    it('should accept and return valid project names', () => {
      for (const valid of [
        'a',
        'angular',
        'angular-cli',
        'components',
        'dev-infra',
        'angular2',
        'a'.repeat(63),
      ]) {
        expect(assertValidExitGateProject(valid)).toBe(valid);
      }
    });

    it('should reject invalid and malicious project names', () => {
      const invalidNames: unknown[] = [
        '',
        'a'.repeat(64),
        '../other',
        'angular/../other',
        'angular/sub',
        'Angular',
        'ANGULAR',
        'angular\nmalicious',
        'angular\r\nmalicious',
        'angular project',
        ' angular',
        'angular ',
        '@angular',
        '@angular/core',
        'angular*',
        'angular?',
        'angular[0]',
        '-angular',
        'angular-',
        '-',
        'angular_cli',
        'angular;rm',
        undefined,
        null,
        123,
      ];

      for (const invalid of invalidNames) {
        expect(() => assertValidExitGateProject(invalid as string)).toThrowError(
          /Invalid OSS Exit Gate project name/,
        );
      }
    });
  });

  describe('assertValidNpmDistTag', () => {
    it('should accept allowed Angular NPM dist-tags', () => {
      for (const valid of [
        'latest',
        'next',
        'do-not-use-exceptional-minor',
        'v18-lts',
        'v20-lts',
        'v100-lts',
      ]) {
        expect(() => assertValidNpmDistTag(valid)).not.toThrow();
      }
    });

    it('should reject disallowed or malicious NPM dist-tags', () => {
      const invalidTags: unknown[] = [
        '',
        'beta',
        'rc',
        'LATEST',
        'v-lts',
        'v18-lts-extra',
        'v18.0-lts',
        'latest\nnext',
        'latest ',
        '../latest',
        'latest*',
        '@latest',
        undefined,
        null,
        42,
      ];

      for (const invalid of invalidTags) {
        expect(() => assertValidNpmDistTag(invalid as string)).toThrowError(/Invalid NPM dist-tag/);
      }
    });
  });

  describe('getExitGateArRepositoryName', () => {
    it('should return `<project>--npm` for valid project names', () => {
      expect(getExitGateArRepositoryName('angular')).toBe('angular--npm');
      expect(getExitGateArRepositoryName('angular-cli')).toBe('angular-cli--npm');
    });

    it('should reject invalid project names', () => {
      expect(() => getExitGateArRepositoryName('../evil')).toThrowError(
        /Invalid OSS Exit Gate project name/,
      );
      expect(() => getExitGateArRepositoryName('-bad')).toThrowError(
        /Invalid OSS Exit Gate project name/,
      );
    });
  });

  describe('getExitGateArRegistryUrl', () => {
    it('should build the Artifact Registry npm URL with trailing slash', () => {
      expect(getExitGateArRegistryUrl('angular')).toBe(
        'https://us-npm.pkg.dev/oss-exit-gate-prod/angular--npm/',
      );
      expect(getExitGateArRegistryUrl('dev-infra')).toBe(
        'https://us-npm.pkg.dev/oss-exit-gate-prod/dev-infra--npm/',
      );
    });

    it('should reject invalid project names', () => {
      expect(() => getExitGateArRegistryUrl('Angular')).toThrowError(
        /Invalid OSS Exit Gate project name/,
      );
    });
  });

  describe('getExitGateManifestGcsUri', () => {
    it('should build the GCS URI for a valid project and manifest file name', () => {
      expect(
        getExitGateManifestGcsUri('angular', 'manifest-20.1.0-abcdef12-1700000000000.json'),
      ).toBe(
        'gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/manifest-20.1.0-abcdef12-1700000000000.json',
      );
    });

    it('should reject invalid project names', () => {
      expect(() => getExitGateManifestGcsUri('../other', 'manifest.json')).toThrowError(
        /Invalid OSS Exit Gate project name/,
      );
    });

    it('should reject invalid or path-traversal manifest file names', () => {
      const invalidFileNames: unknown[] = [
        '',
        '.json',
        'manifest.txt',
        'manifest.json.bak',
        '../manifest.json',
        'foo..bar.json',
        '..json',
        'subdir/manifest.json',
        'manifest*.json',
        'manifest?.json',
        'manifest with space.json',
        'manifest\n.json',
        '@manifest.json',
        undefined,
        null,
      ];

      for (const invalid of invalidFileNames) {
        expect(() => getExitGateManifestGcsUri('angular', invalid as string)).toThrowError(
          /Invalid Exit Gate manifest file name/,
        );
      }
    });
  });

  describe('buildExitGateNpmrcContent', () => {
    it('should generate .npmrc content with env-var indirection and provenance=false', () => {
      const content = buildExitGateNpmrcContent('angular');
      expect(content).toBe(
        [
          'registry=https://us-npm.pkg.dev/oss-exit-gate-prod/angular--npm/',
          '//us-npm.pkg.dev/oss-exit-gate-prod/angular--npm/:_authToken=${EXIT_GATE_AR_TOKEN}',
          'provenance=false',
        ].join('\n') + '\n',
      );
    });

    it('should support a custom auth token environment variable name', () => {
      const content = buildExitGateNpmrcContent('angular-cli', 'CUSTOM_EXIT_GATE_TOKEN_2');
      expect(content).toBe(
        [
          'registry=https://us-npm.pkg.dev/oss-exit-gate-prod/angular-cli--npm/',
          '//us-npm.pkg.dev/oss-exit-gate-prod/angular-cli--npm/:_authToken=${CUSTOM_EXIT_GATE_TOKEN_2}',
          'provenance=false',
        ].join('\n') + '\n',
      );
    });

    it('should reject invalid project names', () => {
      expect(() => buildExitGateNpmrcContent('angular\nregistry=https://evil.test/')).toThrowError(
        /Invalid OSS Exit Gate project name/,
      );
    });

    it('should reject invalid auth token environment variable names', () => {
      const invalidEnvVars: unknown[] = [
        '',
        'lowercase_var',
        '123_STARTS_WITH_DIGIT',
        'TOKEN-WITH-HYPHEN',
        'TOKEN\nINJECTED=1',
        'TOKEN=raw-secret-value',
        'mock-raw-token',
        'TOKEN WITH SPACE',
        null,
      ];

      for (const invalid of invalidEnvVars) {
        expect(() => buildExitGateNpmrcContent('angular', invalid as string)).toThrowError(
          /Invalid auth token environment variable name/,
        );
      }
    });
  });

  describe('buildIsolatedNpmEnv', () => {
    it('should strip all case-insensitive npm_config_* vars and set isolated npm config vars', () => {
      const baseEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin',
        HOME: '/home/test',
        HTTPS_PROXY: 'https://proxy.example.com',
        NPM_CONFIG_PROVENANCE: 'true',
        npm_config_provenance: 'true',
        NPM_CONFIG_REGISTRY: 'https://evil.example.com/',
        npm_config_userconfig: '/home/test/.npmrc',
        NPM_CONFIG_USERCONFIG: '/other/.npmrc',
        'npm_config_@angular:registry': 'https://scoped.example.com/',
        Npm_Config_Dry_Run: 'true',
      };

      const result = buildIsolatedNpmEnv({
        userconfigPath: '/tmp/ar.npmrc',
        globalconfigPath: '/tmp/empty.npmrc',
        cacheDir: '/tmp/npm-cache',
        extraEnv: {
          NPM_CONFIG_PROVENANCE: 'false',
          EXIT_GATE_AR_TOKEN: 'secret-token',
        },
        baseEnv,
      });

      expect(result).toEqual({
        PATH: '/usr/bin',
        HOME: '/home/test',
        HTTPS_PROXY: 'https://proxy.example.com',
        NPM_CONFIG_USERCONFIG: '/tmp/ar.npmrc',
        NPM_CONFIG_GLOBALCONFIG: '/tmp/empty.npmrc',
        NPM_CONFIG_CACHE: '/tmp/npm-cache',
        NPM_CONFIG_PROVENANCE: 'false',
        EXIT_GATE_AR_TOKEN: 'secret-token',
      });
      // Must not mutate the original baseEnv.
      expect(baseEnv['NPM_CONFIG_PROVENANCE']).toBe('true');
      expect(baseEnv['npm_config_userconfig']).toBe('/home/test/.npmrc');
      expect(baseEnv['EXIT_GATE_AR_TOKEN']).toBeUndefined();
    });

    it('should omit optional globalconfig and cache vars when not provided', () => {
      const result = buildIsolatedNpmEnv({
        userconfigPath: '/tmp/empty.npmrc',
        baseEnv: {
          PATH: '/usr/bin',
          npm_config_userconfig: '/home/test/.npmrc',
          NPM_CONFIG_REGISTRY: 'https://override.example.com/',
        },
      });

      expect(result).toEqual({
        PATH: '/usr/bin',
        NPM_CONFIG_USERCONFIG: '/tmp/empty.npmrc',
      });
    });
  });

  describe('createExitGateManifest', () => {
    it('should create an explicit publishing_groups manifest grouped by npm scope and unscoped packages', () => {
      expect(
        createExitGateManifest('latest', [
          {name: '@angular/core', version: '20.1.0'},
          {name: '@angular/common', version: '20.1.0'},
          {name: '@experimental/pkg', version: '0.2001.0'},
          {name: 'rules_angular', version: '20.1.0'},
          {name: 'rules_browsers', version: '20.1.0'},
        ]),
      ).toEqual({
        publish_all: false,
        publishing_groups: [
          {
            namespace: '@angular',
            packages: [
              {name: 'core', version: '20.1.0'},
              {name: 'common', version: '20.1.0'},
            ],
          },
          {
            namespace: '@experimental',
            packages: [{name: 'pkg', version: '0.2001.0'}],
          },
          {
            packages: [
              {name: 'rules_angular', version: '20.1.0'},
              {name: 'rules_browsers', version: '20.1.0'},
            ],
          },
        ],
        registry_config: {
          npm: {
            tags: ['latest'],
          },
        },
      });

      expect(
        createExitGateManifest('v19-lts', [{name: '@angular/core', version: '19.2.3'}]),
      ).toEqual({
        publish_all: false,
        publishing_groups: [
          {
            namespace: '@angular',
            packages: [{name: 'core', version: '19.2.3'}],
          },
        ],
        registry_config: {
          npm: {
            tags: ['v19-lts'],
          },
        },
      });
    });

    it('should omit the namespace property on unscoped package groups', () => {
      const manifest = createExitGateManifest('next', [{name: 'ng-dev', version: '20.1.0-next.0'}]);
      expect('namespace' in manifest.publishing_groups[0]).toBe(false);
    });

    it('should reject invalid dist-tags', () => {
      expect(() =>
        createExitGateManifest('arbitrary-tag', [{name: '@angular/core', version: '20.1.0'}]),
      ).toThrowError(/Invalid NPM dist-tag/);
    });

    it('should reject empty package lists', () => {
      expect(() => createExitGateManifest('latest', [])).toThrowError(
        /requires at least one package/,
      );
    });

    it('should reject invalid npm package names', () => {
      const invalidNames = [
        '',
        '@angular',
        '@angular/',
        '@angular/core/sub',
        '@Angular/core',
        '../evil',
        'angular core',
        'UPPERCASE',
      ];
      for (const name of invalidNames) {
        expect(() => createExitGateManifest('latest', [{name, version: '20.1.0'}])).toThrowError(
          /Invalid NPM package name/,
        );
      }
    });

    it('should reject invalid or non-normalized SemVer package versions', () => {
      const invalidVersions = ['', 'v20.1.0', '20.1', 'not-semver', ' 20.1.0 ', '../20.1.0'];
      for (const version of invalidVersions) {
        expect(() =>
          createExitGateManifest('latest', [{name: '@angular/core', version}]),
        ).toThrowError(/Invalid SemVer version/);
      }
    });

    it('should reject duplicate packages', () => {
      expect(() =>
        createExitGateManifest('latest', [
          {name: '@angular/core', version: '20.1.0'},
          {name: '@angular/core', version: '20.1.0'},
        ]),
      ).toThrowError(/Duplicate package "@angular\/core"/);
    });
  });

  describe('createManifestFileName', () => {
    it('should format manifest file names using normalized SemVer, 8-char SHA prefix, and timestamp', () => {
      expect(createManifestFileName('20.1.0', 'abcdef1234567890', 1700000000000)).toBe(
        'manifest-20.1.0-abcdef12-1700000000000.json',
      );
      expect(createManifestFileName('v20.1.0-next.3', 'ABCDEF12', 1700000000001)).toBe(
        'manifest-20.1.0-next.3-ABCDEF12-1700000000001.json',
      );
      expect(createManifestFileName('20.1.0', '1234567', 1700000000002)).toBe(
        'manifest-20.1.0-1234567-1700000000002.json',
      );
    });

    it('should default timestamp to Date.now() and produce a valid GCS manifest name', () => {
      spyOn(Date, 'now').and.returnValue(1712345678901);
      const fileName = createManifestFileName('20.2.0', '0123456789abcdef');
      expect(fileName).toBe('manifest-20.2.0-01234567-1712345678901.json');
      expect(getExitGateManifestGcsUri('angular', fileName)).toBe(
        'gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/manifest-20.2.0-01234567-1712345678901.json',
      );
    });

    it('should reject invalid SemVer versions', () => {
      for (const invalidVersion of ['', 'not-semver', '../1.0.0', '20.1', '20.1.0\nmalicious']) {
        expect(() =>
          createManifestFileName(invalidVersion, 'abcdef123456', 1700000000000),
        ).toThrowError(/Invalid SemVer version/);
      }
    });

    it('should reject invalid commit SHAs', () => {
      const invalidShas = [
        '',
        '123456',
        'g1234567',
        'a'.repeat(41),
        '../abcd123',
        'abcd1234\n',
        'abcd 1234',
      ];
      for (const invalidSha of invalidShas) {
        expect(() => createManifestFileName('20.1.0', invalidSha, 1700000000000)).toThrowError(
          /Invalid commit SHA/,
        );
      }
    });

    it('should reject invalid timestamps', () => {
      for (const invalidTimestamp of [Number.NaN, -1, 1.5, Number.POSITIVE_INFINITY]) {
        expect(() => createManifestFileName('20.1.0', 'abcdef12', invalidTimestamp)).toThrowError(
          /Invalid timestamp/,
        );
      }
    });
  });

  describe('ExitGateCommand', () => {
    describe('getAccessToken', () => {
      it('should fetch a CI token via _execGcloudForToken without invoking ChildProcess.spawn', async () => {
        const execSpy = spyOn(ExitGateCommand, '_execGcloudForToken').and.resolveTo(
          '  mock-ci-secret-token\n',
        );
        const spawnSpy = spyOn(ChildProcess, 'spawn');
        const maskSecret = jasmine.createSpy('maskSecret');

        const token = await ExitGateCommand.getAccessToken({maskSecret});

        expect(token).toBe('mock-ci-secret-token');
        expect(execSpy).toHaveBeenCalledWith(['auth', 'print-access-token', '--quiet']);
        expect(spawnSpy).not.toHaveBeenCalled();
        expect(maskSecret).toHaveBeenCalledTimes(1);
        expect(maskSecret).toHaveBeenCalledWith('mock-ci-secret-token');
      });

      it('should fetch an ADC token when useApplicationDefault is true', async () => {
        const execSpy = spyOn(ExitGateCommand, '_execGcloudForToken').and.resolveTo(
          'mock-adc-token\r\n',
        );
        const maskSecret = jasmine.createSpy('maskSecret');

        const token = await ExitGateCommand.getAccessToken({
          useApplicationDefault: true,
          maskSecret,
        });

        expect(token).toBe('mock-adc-token');
        expect(execSpy).toHaveBeenCalledWith([
          'auth',
          'application-default',
          'print-access-token',
          '--quiet',
        ]);
        expect(maskSecret).toHaveBeenCalledWith('mock-adc-token');
      });

      it('should reject empty or whitespace-only token output without calling maskSecret', async () => {
        spyOn(ExitGateCommand, '_execGcloudForToken').and.resolveTo('   \n\t  ');
        const maskSecret = jasmine.createSpy('maskSecret');

        await expectAsync(ExitGateCommand.getAccessToken({maskSecret})).toBeRejectedWithError(
          /empty or malformed access token/,
        );
        expect(maskSecret).not.toHaveBeenCalled();
      });

      it('should reject multiline or whitespace-containing token output without leaking output', async () => {
        const execSpy = spyOn(ExitGateCommand, '_execGcloudForToken');
        const maskSecret = jasmine.createSpy('maskSecret');

        for (const badOutput of [
          'mock-secret-line-1\nmock-secret-line-2\n',
          'mock-secret-line-1 mock-secret-line-2',
        ]) {
          execSpy.and.resolveTo(badOutput);

          try {
            await ExitGateCommand.getAccessToken({maskSecret});
            fail('Expected getAccessToken to reject');
          } catch (error) {
            expect(error instanceof Error).toBe(true);
            expect((error as Error).message).toMatch(/empty or malformed access token/);
            expect((error as Error).message).not.toContain('mock-secret-line-1');
            expect((error as Error).message).not.toContain('mock-secret-line-2');
          }
        }
        expect(maskSecret).not.toHaveBeenCalled();
      });

      it('should throw a clear Google Cloud SDK installation error on ENOENT', async () => {
        const enoentError = Object.assign(new Error('spawn gcloud ENOENT'), {code: 'ENOENT'});
        spyOn(ExitGateCommand, '_execGcloudForToken').and.rejectWith(enoentError);

        await expectAsync(ExitGateCommand.getAccessToken()).toBeRejectedWithError(
          'Failed to execute "gcloud". Please ensure the Google Cloud SDK is installed and available in your PATH.',
        );
      });

      it('should throw a sanitized error on non-ENOENT failures without leaking stderr/token', async () => {
        const rawError = Object.assign(new Error('Command failed: mock-leaked-secret'), {code: 1});
        spyOn(ExitGateCommand, '_execGcloudForToken').and.rejectWith(rawError);

        try {
          await ExitGateCommand.getAccessToken({useApplicationDefault: true});
          fail('Expected getAccessToken to reject');
        } catch (error) {
          expect(error instanceof Error).toBe(true);
          expect((error as Error).message).toBe(
            'Failed to obtain GCP access token via "gcloud auth application-default print-access-token" (code: 1).',
          );
          expect((error as Error).message).not.toContain('mock-leaked-secret');
        }
      });
    });

    describe('checkAdcAuthenticated', () => {
      it('should return true when ADC token retrieval succeeds', async () => {
        const getTokenSpy = spyOn(ExitGateCommand, 'getAccessToken').and.resolveTo('mock-valid');

        const result = await ExitGateCommand.checkAdcAuthenticated();

        expect(result).toBe(true);
        expect(getTokenSpy).toHaveBeenCalledWith({useApplicationDefault: true});
      });

      it('should return false when ADC token retrieval fails', async () => {
        spyOn(ExitGateCommand, 'getAccessToken').and.rejectWith(new Error('Not authenticated'));

        const result = await ExitGateCommand.checkAdcAuthenticated();

        expect(result).toBe(false);
      });
    });

    describe('startInteractiveAdcLogin', () => {
      it('should run gcloud auth application-default login interactively', async () => {
        const spawnInteractiveSpy = spyOn(ChildProcess, 'spawnInteractive').and.resolveTo();

        await ExitGateCommand.startInteractiveAdcLogin();

        expect(spawnInteractiveSpy).toHaveBeenCalledWith('gcloud', [
          'auth',
          'application-default',
          'login',
        ]);
      });

      it('should convert ENOENT into a clear Google Cloud SDK error', async () => {
        const enoentError = Object.assign(new Error('spawn gcloud ENOENT'), {code: 'ENOENT'});
        spyOn(ChildProcess, 'spawnInteractive').and.rejectWith(enoentError);

        await expectAsync(ExitGateCommand.startInteractiveAdcLogin()).toBeRejectedWithError(
          'Failed to execute "gcloud". Please ensure the Google Cloud SDK is installed and available in your PATH.',
        );
      });

      it('should propagate non-ENOENT failures', async () => {
        spyOn(ChildProcess, 'spawnInteractive').and.rejectWith(1);

        await expectAsync(ExitGateCommand.startInteractiveAdcLogin()).toBeRejectedWith(1);
      });
    });

    describe('uploadManifest', () => {
      beforeEach(() => {
        spyOn(Log, 'debug');
      });

      it('should resolve local path, upload JSON manifest to GCS, and return GCS URI', async () => {
        const spawnSpy = spyOn(ChildProcess, 'spawn').and.resolveTo({
          stdout: '',
          stderr: '',
          status: 0,
        });

        const localPath = 'tmp/manifest-20.1.0-abcdef12-1700000000000.json';
        const expectedResolved = resolve(localPath);
        const expectedUri =
          'gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/manifest-20.1.0-abcdef12-1700000000000.json';

        const result = await ExitGateCommand.uploadManifest(
          localPath,
          'angular',
          'manifest-20.1.0-abcdef12-1700000000000.json',
        );

        expect(result).toBe(expectedUri);
        expect(spawnSpy).toHaveBeenCalledWith(
          'gcloud',
          [
            'storage',
            'cp',
            '--content-type=application/json',
            '--quiet',
            expectedResolved,
            expectedUri,
          ],
          {mode: 'silent'},
        );
      });

      it('should pass CLOUDSDK_AUTH_ACCESS_TOKEN via env when accessToken is provided', async () => {
        const spawnSpy = spyOn(ChildProcess, 'spawn').and.resolveTo({
          stdout: '',
          stderr: '',
          status: 0,
        });

        const localPath = 'tmp/manifest-20.1.0-abcdef12-1700000000000.json';
        const expectedResolved = resolve(localPath);
        const expectedUri =
          'gs://oss-exit-gate-prod-projects-bucket/angular/npm/manifests/manifest-20.1.0-abcdef12-1700000000000.json';

        const result = await ExitGateCommand.uploadManifest(
          localPath,
          'angular',
          'manifest-20.1.0-abcdef12-1700000000000.json',
          {accessToken: 'mock-local-adc-token'},
        );

        expect(result).toBe(expectedUri);
        expect(spawnSpy).toHaveBeenCalledWith(
          'gcloud',
          [
            'storage',
            'cp',
            '--content-type=application/json',
            '--quiet',
            expectedResolved,
            expectedUri,
          ],
          {
            mode: 'silent',
            sensitiveOutput: true,
            env: {...process.env, CLOUDSDK_AUTH_ACCESS_TOKEN: 'mock-local-adc-token'},
          },
        );
      });

      it('should omit env when options.accessToken is undefined', async () => {
        const spawnSpy = spyOn(ChildProcess, 'spawn').and.resolveTo({
          stdout: '',
          stderr: '',
          status: 0,
        });

        await ExitGateCommand.uploadManifest('/tmp/manifest.json', 'angular', 'manifest.json', {});

        expect(spawnSpy).toHaveBeenCalledTimes(1);
        expect(spawnSpy.calls.argsFor(0)[2]).toEqual({mode: 'silent'});
      });

      it('should reject local paths containing glob characters before invoking gcloud', async () => {
        const spawnSpy = spyOn(ChildProcess, 'spawn');

        for (const globPath of [
          '/tmp/manifest*.json',
          '/tmp/manifest?.json',
          '/tmp/manifest[0].json',
          '/tmp/manifest].json',
        ]) {
          await expectAsync(
            ExitGateCommand.uploadManifest(globPath, 'angular', 'manifest.json'),
          ).toBeRejectedWithError(/must not contain glob characters/);
        }
        expect(spawnSpy).not.toHaveBeenCalled();
      });

      it('should reject empty local paths and invalid project or manifest names', async () => {
        const spawnSpy = spyOn(ChildProcess, 'spawn');

        await expectAsync(
          ExitGateCommand.uploadManifest('   ', 'angular', 'manifest.json'),
        ).toBeRejectedWithError(/Local manifest path must be a non-empty string/);
        await expectAsync(
          ExitGateCommand.uploadManifest('/tmp/manifest.json', 'BadProject', 'manifest.json'),
        ).toBeRejectedWithError(/Invalid OSS Exit Gate project name/);
        await expectAsync(
          ExitGateCommand.uploadManifest('/tmp/manifest.json', 'angular', '../manifest.json'),
        ).toBeRejectedWithError(/Invalid Exit Gate manifest file name/);
        expect(spawnSpy).not.toHaveBeenCalled();
      });
    });
  });
});
