import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import type * as Mocha from 'mocha';

// VS Code 1.97 has a version of Node that can't load Mocha 12 with require(), as parts of it are ES modules.
// The bundle that Mocha has for browsers is a single file without them, and works in the same way.
// Only errors outside of a test aren't noticed with it.
function loadMocha(): typeof Mocha {
	try {
		return require('mocha');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ERR_REQUIRE_ESM') {
			throw error;
		}
	}
	const bundle = path.join(path.dirname(require.resolve('mocha')), 'mocha.js');
	vm.runInThisContext(fs.readFileSync(bundle, 'utf8'), { filename: bundle });
	return (globalThis as unknown as { ['Mocha']: typeof Mocha })['Mocha'];
}

export function run(): Promise<void> {
	return new Promise((c, e) => {
		try {
			const mocha = new (loadMocha())({ ui: 'tdd', color: true, reporter: 'spec' });
			// Add files to the test suite, only those whose name contains TEST_FILE if it is set
			for (const file of fs.readdirSync(__dirname)) {
				if (file.endsWith('.test.js') && file.includes(process.env.TEST_FILE ?? '')) {
					const fullPath = path.resolve(__dirname, file);
					mocha.suite.emit('pre-require', globalThis, fullPath, mocha);
					require(fullPath);
				}
			}

			// Run the mocha test
			mocha.run(failures => {
				if (failures > 0) {
					e(new Error(`${failures} tests failed.`));
				} else {
					c();
				}
			});
		} catch (err) {
			console.error(err);
			e(err);
		}
	});
}
