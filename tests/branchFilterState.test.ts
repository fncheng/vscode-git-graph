import * as vscode from './mocks/vscode';
jest.mock('vscode', () => vscode, { virtual: true });

import { BaseGitGraphView } from '../src/baseGitGraphView';
import { ExtensionState } from '../src/extensionState';
import { CommitOrdering, RequestLoadCommits, RequestLoadRepoInfo } from '../src/types';

describe('repository branch filter', () => {
	it('keeps exclusions per repository and defaults old state to include', () => {
		const saved = { branchFilterMode: 'exclude', excludedBranchRefs: ['refs/heads/old'] };
		const state: ExtensionState = Object.assign(Object.create(ExtensionState.prototype), {
			workspaceState: { get: () => ({ '/a': saved, '/b': { name: 'Legacy' } }) }
		});
		const repos = state.getRepos();
		expect(repos['/a']).toMatchObject(saved);
		expect(repos['/b']).toMatchObject({ branchFilterMode: 'include', excludedBranchRefs: [] });
	});

	// Exercise the shared editor and panel message handler without starting a VS Code host.
	const repoInfo: RequestLoadRepoInfo = {
		command: 'loadRepoInfo', repo: '/a', refreshId: 7, excludeMode: true,
		showRemoteBranches: true, showStashes: false, hideRemotes: [], simplifyByDecoration: false
	};
	const commits: RequestLoadCommits = {
		command: 'loadCommits', repo: '/a', refreshId: 10, repoInfoRefreshId: 7,
		branches: null, excludedBranchRefs: ['refs/heads/old'], authors: null, maxCommits: 300,
		showTags: true, showRemoteBranches: true, includeCommitsMentionedByReflogs: false,
		onlyFollowFirstParent: false, commitOrdering: CommitOrdering.Date, remotes: [],
		hideRemotes: [], stashes: [], simplifyByDecoration: false, pathFilter: null
	};

	it.each([
		['same refresh', '/a', 7, true],
		['other repository', '/b', 7, false],
		['other refresh', '/a', 6, false]
	] as const)('only reuses extension-side refs once (%s)', async (_, repo, refreshId, reuse) => {
		const refSnapshot = [{ ref: 'refs/heads/main', hash: 'abc', current: true, target: '', peeledHash: '' }];
		const branchRefs = [{ ref: 'refs/heads/main', visible: true }];
		const getRepoInfo = jest.fn().mockResolvedValue({ branchRefs, refSnapshot, error: null });
		const getCommits = jest.fn().mockResolvedValue({ commits: [], error: null });
		const sendMessage = jest.fn();
		const view: BaseGitGraphView = Object.assign(Object.create(BaseGitGraphView.prototype), {
			currentRepo: '/a', dataSource: { getRepoInfo, getCommits }, sendMessage,
			repoFileWatcher: { mute: jest.fn(), unmute: jest.fn() }
		});
		await view['respondToMessage'](repoInfo);
		expect(getRepoInfo).toHaveBeenCalledWith('/a', true, false, [], true);
		expect(sendMessage.mock.calls[0][0].branchRefs).toEqual(branchRefs);
		expect(sendMessage.mock.calls[0][0]).not.toHaveProperty('refSnapshot');
		await view['respondToMessage']({ ...commits, repo, repoInfoRefreshId: refreshId });
		expect(getCommits.mock.calls[0].slice(-2)).toEqual([commits.excludedBranchRefs, reuse ? refSnapshot : undefined]);
		await view['respondToMessage']({ ...commits, refreshId: 11 });
		expect(getCommits.mock.calls[1].slice(-1)).toEqual([undefined]);
	});
});
