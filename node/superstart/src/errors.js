/** Stops the run with a message for the developer; exitCode tells scripts why. */
export class StepError extends Error {
	constructor(message, exitCode = 1) {
		super(message);
		this.exitCode = exitCode;
	}
}

export const EXIT = { failed: 1, secrets: 3 };
