import * as fs from 'fs';
import * as path from 'path';
import * as Mocha from 'mocha';

export function run(): Promise<void> {
	// Create the mocha test
	const mocha = new Mocha({
		ui: 'tdd',
		color: true
	});

	// Add files to the test suite, only those whose name contains TEST_FILE if it is set
	fs.readdirSync(__dirname)
		.filter(f => f.endsWith('.test.js') && f.includes(process.env.TEST_FILE ?? ''))
		.forEach(f => mocha.addFile(path.resolve(__dirname, f)));

	return new Promise((c, e) => {
		try {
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
