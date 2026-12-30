import { promises as fs } from 'fs';

// Windows refuses to delete a folder while a program uses it, and VS Code's own git extension may still do.
// This waits without blocking, as that extension runs in the same process as the tests.
export function removeFolder(directory: string): Promise<void> {
	return fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
