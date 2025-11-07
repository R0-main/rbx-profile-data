import { ReplicatedStorage } from "@rbxts/services";
import {PatchStep} from "./Bridge.Class"

// ============================================================================
// TYPES
// ============================================================================

type PathInput = string | (string | number)[];

interface PatchMessage {
	op: "set" | "inc" | "patch" | "snapshot";
	path?: string;
	value?: unknown;
	delta?: number;
	steps?: PatchStep[];
	data?: Map<string, unknown>;
}

// ============================================================================
// CLIENT PROFILE CLASS
// ============================================================================

export class ClientProfile {
	private data: Map<string, unknown> | undefined;
	private changed: BindableEvent<(patch: PatchMessage) => void>;
	private connection?: RBXScriptConnection;

	private remotesFolder: Folder;
	private snapshotRF: RemoteFunction;
	private changeRE: RemoteEvent;
	private clientReqRE: RemoteEvent;

	constructor() {
		// Get remotes
		this.remotesFolder = ReplicatedStorage.WaitForChild("ProfileRemotes") as Folder;
		this.snapshotRF = this.remotesFolder.WaitForChild("RequestSnapshot") as RemoteFunction;
		this.changeRE = this.remotesFolder.WaitForChild("Change") as RemoteEvent;
		this.clientReqRE = this.remotesFolder.WaitForChild("ClientRequestChange") as RemoteEvent;

		// Create bindable event for change notifications
		this.changed = new Instance("BindableEvent") as BindableEvent<(patch: PatchMessage) => void>;

		// Initialize data and setup listeners
		this.initialize();
	}

	// ========================================================================
	// PUBLIC API
	// ========================================================================

	/**
	 * Returns the live data table mirror
	 */
	public Get(): Map<string, unknown> | undefined {
		return this.data;
	}

	/**
	 * Connect to data changes
	 * @param callback Function to call when data changes
	 * @returns RBXScriptConnection that can be disconnected
	 */
	public OnChanged(callback: (patch: PatchMessage) => void): RBXScriptConnection {
		return this.changed.Event.Connect(callback);
	}

	/**
	 * Request server to set a value at the given path
	 * Only works if the server has whitelisted this path for client writes
	 */
	public Set(path: PathInput, value: unknown): void {
		this.clientReqRE.FireServer({
			op: "set",
			path: path,
			value: value,
		} as PatchMessage);
	}

	/**
	 * Request server to increment a value at the given path
	 * Only works if the server has whitelisted this path for client writes
	 */
	public Increment(path: PathInput, delta: number): void {
		this.clientReqRE.FireServer({
			op: "inc",
			path: path,
			delta: delta,
		} as PatchMessage);
	}

	/**
	 * Disconnect all connections and cleanup
	 */
	public Destroy(): void {
		this.connection?.Disconnect();
		this.changed.Destroy();
	}

	// ========================================================================
	// PRIVATE HELPER METHODS
	// ========================================================================

	/**
	 * Converts a path input to an array of keys
	 * Examples: "player.stats.coins" -> ["player", "stats", "coins"]
	 *           ["player", "stats", "coins"] -> ["player", "stats", "coins"]
	 */
	private normalizePath(path: PathInput): (string | number)[] {
		if (typeIs(path, "table")) {
			return [...(path as (string | number)[])];
		}
		return tostring(path).split(".").filter((part) => part !== "");
	}

	/**
	 * Gets a value from a nested object using a path
	 */
	private getAtPath(root: Map<string, unknown>, path: PathInput): unknown {
		const keys = this.normalizePath(path);

		return keys.reduce<unknown>((cursor, key) => {
			if (!(typeIs(cursor, "table"))) {
				return undefined;
			}
			return (cursor as Map<string, unknown>).get(tostring(key));
		}, root);
	}

	/**
	 * Sets a value in a nested object using a path
	 * Creates intermediate objects if they don't exist
	 */
	private setAtPath(root: Map<string, unknown>, path: PathInput, value: unknown): void {
		const keys = this.normalizePath(path);

		// Navigate to the parent object, creating intermediate objects as needed
		const parent = keys.reduce<Map<string, unknown>>((cursor, key, index) => {
			const keyStr = tostring(key);
			if (index === keys.size() - 1) {
				return cursor;
			}
			// be roblox-ts compatible do not use `instanceof`
			if (!(typeIs(cursor.get(keyStr), "table"))) {
				cursor.set(keyStr, new Map<string, unknown>());
			}
			return cursor.get(keyStr) as Map<string, unknown>;
		}, root);

		// Set the final value
		const lastKey = keys[keys.size() - 1];
		parent.set(tostring(lastKey), value);
	}

	/**
	 * Applies a patch message to the local data
	 */
	private applyPatch(root: Map<string, unknown>, patch: PatchMessage): void {
		if (!patch) return;

		if (patch.op === "set" && patch.path !== undefined) {
			this.setAtPath(root, patch.path, patch.value);
		} else if (patch.op === "inc" && patch.path !== undefined) {
			const old = this.getAtPath(root, patch.path);
			const oldNum = typeIs(old, "number") ? old : 0;
			const delta = tonumber(patch.delta) ?? 0;
			this.setAtPath(root, patch.path, oldNum + delta);
		} else if (patch.op === "patch" && typeIs(patch.steps, "table")) {
			patch.steps.forEach((step) => {
				if (step.op === "set") {
					this.setAtPath(root, step.path, step.value);
				} else if (step.op === "inc") {
					const old = this.getAtPath(root, step.path);
					const oldNum = typeIs(old, "number") ? old : 0;
					const delta = tonumber(step.delta) ?? 0;
					this.setAtPath(root, step.path, oldNum + delta);
				}
			});
		} else if (patch.op === "snapshot" && patch.data !== undefined) {
			// Replace entire table
			// First, clear all existing keys
			root.clear();

			// Then, copy all new data
			root.forEach((value, key) => {
				root.set(key, value);
			});
		}
	}

	/**
	 * Initializes the client profile by requesting snapshot and setting up listeners
	 */
	private async initialize(): Promise<void> {
		// Request initial snapshot from server (with retry logic)
		while (!this.data) {
			const snapshot = this.snapshotRF.InvokeServer() as Map<string, unknown> | undefined;
			if (snapshot) {
				this.data = snapshot;
			} else {
				// Wait before retrying
				task.wait(0.1);
			}
		}

		// Setup listener for server changes
		this.connection = this.changeRE.OnClientEvent.Connect((patch: unknown) => {
			if (this.data) {
				this.applyPatch(this.data, patch as PatchMessage);
				this.changed.Fire(patch as PatchMessage);
			}
		});
	}
}

export default ClientProfile;