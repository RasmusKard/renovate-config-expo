import assert from 'node:assert/strict';
import test from 'node:test';

import { fetchSdkPackages, presetFiles } from './generate.mjs';

const files = presetFiles(54, {
  sdkVersion: '54.0.0',
  versionsEndpointPackages: ['expo', 'react', 'react-native'],
  nativeModulesEndpointPackages: ['@expo/vector-icons', 'expo-camera'],
});
const preset = JSON.parse(files['default.json']);
const expoRules = preset.packageRules.filter((rule) => rule.overrideDatasource);

test('presetFiles reads versions from the Expo API for that SDK', () => {
  const { 'expo-sdk-54-native-modules': nativeModules, 'expo-sdk-54-versions': versions } =
    preset.customDatasources;
  assert.equal(nativeModules.defaultRegistryUrlTemplate, 'https://api.expo.dev/v2/sdks/54.0.0/native-modules');
  assert.equal(versions.defaultRegistryUrlTemplate, 'https://api.expo.dev/v2/versions/latest');
  assert.match(versions.transformTemplates[0], /data\.sdkVersions\.`54\.0\.0`/);
});

test('presetFiles routes each package through exactly one rule in one group', () => {
  const datasourceByName = {};
  for (const rule of expoRules) {
    assert.equal(rule.groupName, 'Expo SDK 54');
    const datasource = preset.customDatasources[rule.overrideDatasource.replace(/^custom\./, '')];
    assert.deepEqual(rule.registryUrls, [datasource.defaultRegistryUrlTemplate]);
    for (const name of rule.matchPackageNames) {
      assert.ok(!(name in datasourceByName), `${name} is in more than one rule`);
      datasourceByName[name] = rule.overrideDatasource;
    }
  }
  assert.deepEqual(datasourceByName, {
    '@expo/vector-icons': 'custom.expo-sdk-54-native-modules',
    'expo-camera': 'custom.expo-sdk-54-native-modules',
    expo: 'custom.expo-sdk-54-versions',
    react: 'custom.expo-sdk-54-versions',
    'react-native': 'custom.expo-sdk-54-versions',
  });
});

test('each rule still matches after Renovate switches the package to its Expo datasource', () => {
  for (const rule of expoRules) {
    assert.deepEqual(rule.matchDatasources, ['npm', rule.overrideDatasource]);
  }
});

test('each rule proposes the Expo version inside the current range and without a release date', () => {
  for (const rule of expoRules) {
    assert.equal(rule.rangeStrategy, 'bump');
    assert.equal(rule.minimumReleaseAge, null);
  }
});

test('the scoped preset limits the Expo rules to the files in its argument', () => {
  assert.deepEqual(Object.keys(files).sort(), ['default.json', 'scoped.json']);
  const scoped = JSON.parse(files['scoped.json']);
  assert.deepEqual(scoped.customDatasources, preset.customDatasources);
  assert.deepEqual(scoped.customManagers, preset.customManagers);
  assert.deepEqual(
    scoped.packageRules,
    preset.packageRules.map((rule) =>
      expoRules.includes(rule) ? { ...rule, matchFileNames: ['{{args}}'] } : rule,
    ),
  );
});

test("Renovate's built-in preset manager leaves SHA pins of this preset to the pin manager", () => {
  const builtinManagerRules = preset.packageRules.filter((rule) => rule.matchManagers);
  assert.deepEqual(builtinManagerRules, [
    {
      matchManagers: ['renovate-config'],
      matchPackageNames: ['RasmusKard/renovate-config-expo'],
      matchCurrentValue: '/^[0-9a-f]{40}$/',
      enabled: false,
    },
  ]);
});

test('the pin manager reads Renovate config files only', () => {
  const [{ managerFilePatterns }] = preset.customManagers;
  const fileRegex = new RegExp(managerFilePatterns[0].slice(1, -1));
  for (const file of ['renovate.json', 'renovate.json5', '.renovaterc', '.renovaterc.json', '.github/renovate.json5', '.gitlab/.renovaterc.json']) {
    assert.match(file, fileRegex);
  }
  for (const file of ['package.json', 'renovate.json.bak', 'apps/x-renovate.json']) {
    assert.doesNotMatch(file, fileRegex);
  }
});

test('the pin manager reads the SHA and version from a pinned preset line', () => {
  const [{ matchStrings, depNameTemplate, datasourceTemplate }] = preset.customManagers;
  assert.equal(depNameTemplate, 'RasmusKard/renovate-config-expo');
  assert.equal(datasourceTemplate, 'github-tags');
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const pinnedLines = [
    `    "github>RasmusKard/renovate-config-expo//sdk-58/default#${sha}" // v1.2.3`,
    `"github>RasmusKard/renovate-config-expo//sdk-58/scoped#${sha}(apps/mobile/**)" // v1.2.3`,
    `    'github>RasmusKard/renovate-config-expo//sdk-58/default#${sha}', // v1.2.3`,
    `'github>RasmusKard/renovate-config-expo//sdk-58/scoped#${sha}(apps/mobile/**)', // v1.2.3`,
  ];
  for (const line of pinnedLines) {
    const { currentDigest, currentValue } = line.match(new RegExp(matchStrings[0])).groups;
    assert.deepEqual({ currentDigest, currentValue }, { currentDigest: sha, currentValue: 'v1.2.3' }, line);
    assert.doesNotMatch(line.replace(/\s*\/\/ v1\.2\.3$/, ''), new RegExp(matchStrings[0]));
  }
});

const stubExpoApi = (t, { sdkVersion = '58.0.0', relatedPackages = {}, nativeModules = [] }) =>
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () => ({
      data: url.endsWith('/versions/latest')
        ? { sdkVersions: { [sdkVersion]: { expoVersion: '~58.0.0', facebookReactNativeVersion: '0.88.0', relatedPackages } } }
        : nativeModules.map((npmPackage) => ({ npmPackage, versionRange: '~1.0.0' })),
    }),
  }));

test('fetchSdkPackages accepts the package names Expo publishes', async (t) => {
  stubExpoApi(t, { relatedPackages: { '@types/react': '~19.0.0' }, nativeModules: ['expo-camera', '@react-native-community/netinfo'] });
  const { nativeModulesEndpointPackages, versionsEndpointPackages } = (await fetchSdkPackages()).get(58);
  assert.deepEqual(nativeModulesEndpointPackages, ['@react-native-community/netinfo', 'expo-camera']);
  assert.ok(versionsEndpointPackages.includes('@types/react'));
});

test('fetchSdkPackages rejects names and SDK versions that are not plain npm names and versions', async (t) => {
  for (const nativeModules of [['*'], ['/.*/'], ['!expo-camera'], ['Expo-Camera']]) {
    stubExpoApi(t, { nativeModules });
    await assert.rejects(fetchSdkPackages(), /Unexpected value from the Expo API/);
  }
  stubExpoApi(t, { relatedPackages: { '*': '1.0.0' } });
  await assert.rejects(fetchSdkPackages(), /Unexpected value from the Expo API/);
  stubExpoApi(t, { sdkVersion: '58.0.0/../evil' });
  await assert.rejects(fetchSdkPackages(), /Unexpected value from the Expo API/);
});
