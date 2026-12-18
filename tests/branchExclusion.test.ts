import { mockSpyOnSpawn } from './mocks/spawn';
import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });
jest.mock('../src/askpass/askpassManager');
jest.mock('../src/logger');

import * as cp from 'child_process';
import { ConfigurationChangeEvent } from 'vscode';
import { BranchReference, DataSource } from '../src/dataSource';
import { Logger } from '../src/logger';
import { CommitOrdering } from '../src/types';
import { GitExecutable } from '../src/utils';
import { EventEmitter } from '../src/utils/event';

const separator = 'XX7Nal-YARtTpjCikii9nJxER19D6diSyk-AWkPb';
const commit = (hash: string, parents = '') => [hash, parents, 'Author', 'author@example.com', '100', hash].join(separator) + '\n';
const reference = (ref: string, hash: string, target = '', current = false, peeledHash = '') => [ref, hash, target, current ? '*' : ' ', peeledHash].join('\0') + '\n';

describe('branch exclusions', () => {
	let dataSource: DataSource;
	let spy: jest.SpyInstance;
	let configuration: EventEmitter<ConfigurationChangeEvent>;
	let executable: EventEmitter<GitExecutable>;
	let logger: Logger;
	beforeEach(() => {
		spy = jest.spyOn(cp, 'spawn');
		configuration = new EventEmitter<ConfigurationChangeEvent>();
		executable = new EventEmitter<GitExecutable>();
		logger = new Logger();
		vscode.mockExtensionSettingReturnValue('repository.showUncommittedChanges', false);
		vscode.mockExtensionSettingReturnValue('repository.showRemoteHeads', true);
		dataSource = new DataSource({ path: '/git', version: '2.25.0' }, configuration.subscribe, executable.subscribe, logger);
	});
	afterEach(() => {
		dataSource.dispose();
		configuration.dispose();
		executable.dispose();
		logger.dispose();
		spy.mockRestore();
	});

	const output = (stdout: string, code = 0) => mockSpyOnSpawn(spy, (events, stderr, stream) => {
		stream['data'](Buffer.from(stdout));
		stream['close']();
		stderr['close']();
		events['exit'](code);
	});
	const load = (excluded: string[], path: string | null = null, remote = true, hidden: string[] = [], snapshot?: ReadonlyArray<BranchReference>) => dataSource.getCommits('/repo', null, null, 30, true, remote, false, false, CommitOrdering.Date, ['origin'], hidden, [], false, path, excluded, snapshot);
	const main = reference('refs/heads/main', 'a', '', true);

	it('keeps a shared tip and filters excluded local and symbolic remote labels', async () => {
		output(main + reference('refs/heads/feature', 'a') + reference('refs/remotes/origin/feature', 'a') + reference('refs/remotes/origin/HEAD', 'a', 'refs/remotes/origin/feature'));
		output(commit('a'));
		const result = await load(['refs/heads/feature', 'refs/remotes/origin/feature']);
		expect(result.error).toBeNull();
		expect(result.commits[0].heads).toEqual(['main']);
		expect(result.commits[0].remotes).toEqual([]);
		expect(spy.mock.results[1].value.stdin.end).toHaveBeenCalledWith('a\n');
		expect(spy.mock.calls[1][1]).toContain('--stdin');
		expect(spy.mock.calls[1][1]).not.toContain('HEAD');
	});

	it('returns empty when every visible branch is excluded without log or HEAD fallback', async () => {
		output(main + reference('refs/remotes/origin/main', 'a'));
		const result = await load(['refs/heads/main'], 'file.txt', false);
		expect(result.commits).toEqual([]);
		expect(result.moreCommitsAvailable).toBe(false);
		expect(result.head).toBeNull();
		expect(spy).toHaveBeenCalledTimes(1);
	});

	it('shares the same input for both path queries and never restores excluded HEAD', async () => {
		output(main + reference('refs/heads/feature', 'b'));
		output('b\x00100\n');
		output(commit('b'));
		const result = await load(['refs/heads/main'], 'file.txt');
		expect(result.commits.map(item => item.hash)).toEqual(['b']);
		expect(spy).toHaveBeenCalledTimes(3);
		expect(spy.mock.results[1].value.stdin.end).toHaveBeenCalledWith('b\n');
		expect(spy.mock.results[2].value.stdin.end).toHaveBeenCalledWith('b\n');
	});

	it('retains annotated tags on visible history and prevents excluded orphan annotations', async () => {
		output(main + reference('refs/heads/feature', 'b') + reference('refs/tags/v1', 'tag-object', '', false, 'a'));
		output('a\x00100\n');
		output(commit('a'));
		const result = await load(['refs/heads/feature'], 'file.txt');
		expect(result.commits[0].tags).toEqual([{ name: 'v1', annotated: true }]);
		expect(result.commits[0].heads).toEqual(['main']);
		expect(spy).toHaveBeenCalledTimes(3);
	});

	it('preserves the old query without adding a reference read for empty exclusions', async () => {
		output(commit('a'));
		output('a HEAD\na refs/heads/main\n');
		const result = await load([]);
		expect(result.commits[0].heads).toEqual(['main']);
		expect(spy.mock.calls[0][1]).toContain('--branches');
		expect(spy).toHaveBeenCalledTimes(2);
	});

	it('ignores exclusions of deleted references and preserves Show All', async () => {
		output(main);
		output(commit('a'));
		output('a HEAD\na refs/heads/main\n');
		await load(['refs/heads/deleted']);
		expect(spy.mock.calls[1][1]).toContain('--branches');
	});

	it('hides remote roots while retaining full branch options for exclusion cleanup', async () => {
		output(main + reference('refs/remotes/origin/main', 'a') + reference('refs/remotes/origin/HEAD', 'a', 'refs/remotes/origin/main'));
		output('origin\n');
		const result = await dataSource.getRepoInfo('/repo', true, false, ['origin'], true);
		expect(result.branches).toEqual(['main']);
		expect(result.branchRefs).toEqual([{ ref: 'refs/heads/main', visible: true }, { ref: 'refs/remotes/origin/main', visible: false }]);
		expect(result.refSnapshot).toHaveLength(3);
	});

	it('uses a provided refresh snapshot and reads fresh references on the next query', async () => {
		const snapshot: BranchReference[] = [{ ref: 'refs/heads/main', hash: 'a', target: '', current: true, peeledHash: '' }, { ref: 'refs/heads/feature', hash: 'b', target: '', current: false, peeledHash: '' }];
		output(commit('a'));
		await load(['refs/heads/feature'], null, true, [], snapshot);
		expect(spy).toHaveBeenCalledTimes(1);
		output(reference('refs/heads/main', 'new-tip', '', true) + reference('refs/heads/feature', 'b'));
		output(commit('new-tip'));
		const next = await load(['refs/heads/feature']);
		expect(next.commits[0].hash).toBe('new-tip');
		expect(spy.mock.calls[1][1][0]).toBe('for-each-ref');
	});

	it('omits detached HEAD without adding detached history as a root', async () => {
		output(reference('refs/heads/main', 'a') + reference('refs/heads/feature', 'b'));
		output(commit('a'));
		const result = await load(['refs/heads/feature']);
		expect(result.head).toBeNull();
		expect(result.commits.map(item => item.hash)).toEqual(['a']);
		expect(spy.mock.results[1].value.stdin.end).toHaveBeenCalledWith('a\n');
	});

	it('returns reference errors instead of showing all history', async () => {
		output('', 1);
		const result = await load(['refs/heads/main']);
		expect(result.error).not.toBeNull();
		expect(result.commits).toEqual([]);
		expect(spy).toHaveBeenCalledTimes(1);
	});
});
