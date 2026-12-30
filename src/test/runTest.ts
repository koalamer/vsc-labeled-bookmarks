import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { runTests } from '@vscode/test-electron';

async function main() {
	try {
		// The folder containing the Extension Manifest package.json
		// Passed to `--extensionDevelopmentPath`
		const extensionDevelopmentPath = path.resolve(__dirname, '../../');

		// The path to test runner
		// Passed to --extensionTestsPath
		const extensionTestsPath = path.resolve(__dirname, './suite/index');

		// A separate profile makes it possible to run the tests while VSCode is in use
		const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-'));
		// The trash doesn't work for temporary files
		fs.mkdirSync(path.join(userDataDir, 'User'));
		// eslint-disable-next-line @typescript-eslint/naming-convention
		fs.writeFileSync(path.join(userDataDir, 'User', 'settings.json'), JSON.stringify({ 'files.enableTrash': false }));

		// A workspace with a folder inside another one. The names have characters that are escaped in locations.
		const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lbm-workspace-'));
		fs.mkdirSync(path.join(workspaceDir, 'outer é', 'inner'), { recursive: true });
		fs.mkdirSync(path.join(workspaceDir, 'other'));
		fs.writeFileSync(path.join(workspaceDir, 'outer é', 'inner', 'a #1%.txt'), 'one\ntwo\n');
		const workspaceFile = path.join(workspaceDir, 'test.code-workspace');
		fs.writeFileSync(workspaceFile, JSON.stringify({
			folders: [{ path: 'outer é/inner' }, { path: 'other' }, { path: 'outer é' }]
		}));

		// Download VS Code, unzip it and run the integration test
		await runTests({
			extensionDevelopmentPath,
			extensionTestsPath,
			// for looking at what the extension saved
			// eslint-disable-next-line @typescript-eslint/naming-convention
			extensionTestsEnv: { LBM_USER_DATA_DIR: userDataDir },
			version: process.env.VSCODE_VERSION, // the latest one if not set
			launchArgs: [workspaceFile, '--user-data-dir', userDataDir, '--disable-extensions', '--skip-welcome', '--disable-workspace-trust']
		});
	} catch (err) {
		console.error('Failed to run tests');
		process.exit(1);
	}
}

main();
