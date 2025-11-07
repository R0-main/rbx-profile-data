import { Players, ReplicatedStorage } from "@rbxts/services";

// Import your ProfileStore module - adjust the path as needed
import ProfileStore, { ProfileStoreModule } from "./ProfileStore";
// import { ProfileData } from "server/DataStorage/DataService";

// ============================================================================
// TYPES
// ============================================================================

export type PathInput = string | (string | number)[];

export interface PatchStep {
	op: "set" | "inc";
	path: PathInput;
	value?: unknown;
	delta?: number;
}

interface PatchMessage {
	op: "set" | "inc" | "patch";
	path?: string;
	value?: unknown;
	delta?: number;
	steps?: PatchStep[];
}

interface SetOptions {
	save?: boolean;
}

type ValidatorFunction = (
	player: Player,
	oldValue: unknown,
	newValue: unknown,
	step: PatchStep | PatchMessage,
) => boolean;

type Profile<T> = ProfileStore.Profile<T>;

interface ReadyWaiterEntry<T> {
	cb: (player: Player, profile: Profile<T>) => void;
	disconnected: boolean;
}

// ============================================================================
// PROFILE BRIDGE CLASS
// ============================================================================

export default class Bridge<T> {
	private store: ReturnType<ProfileStore.ProfileStoreModule["New"]>;
	private profiles = new Map<Player, Profile<T>>();
	private clientEditable = new Map<string, ValidatorFunction | true>();
	private readyWaiters = new Map<Player, ReadyWaiterEntry<T>[]>();

	private remotesFolder: Folder;
	private snapshotRF: RemoteFunction;
	private changeRE: RemoteEvent;
	private clientReqRE: RemoteEvent;

	// RBXScriptConnections for cleanup
	private connections: RBXScriptConnection[] = [];

	constructor(storeName: string, template: T &  ProfileStore.JSONAcceptable) {
		// Initialize ProfileStore

		this.store = (ProfileStore as any as ProfileStoreModule).New(storeName, template);

		// Setup remotes
		this.remotesFolder = this.getOrCreateRemotesFolder();
		this.snapshotRF = this.getOrCreateRemoteFunction("RequestSnapshot");
		this.changeRE = this.getOrCreateRemoteEvent("Change");
		this.clientReqRE = this.getOrCreateRemoteEvent("ClientRequestChange");

		// Setup remote handlers
		this.setupRemoteHandlers();

		// Setup player lifecycle
		this.setupPlayerLifecycle();
	}

	// ========================================================================
	// PUBLIC API
	// ========================================================================

	public GetProfile(player: Player): Profile<T> | undefined {
		return this.profiles.get(player);
	}

	public GetData(player: Player): Profile<T>["Data"] | undefined {
		const prof = this.profiles.get(player);
		return prof?.Data;
	}

	public Set(player: Player, path: PathInput, value: unknown, opts?: SetOptions): void {
		const prof = this.profiles.get(player);
		if (!prof) return;

		this.setAtPath(prof.Data, path, value);
		this.broadcast(player, {
			op: "set",
			path: tostring(path),
			value: value,
		});

		if (opts?.save) {
			prof.Save();
		}
	}

	public Increment(player: Player, path: PathInput, delta: number, opts?: SetOptions): number | undefined {
		const prof = this.profiles.get(player);
		if (!prof) return undefined;

		const newVal = this.incrementAtPath(prof.Data, path, delta);
		this.broadcast(player, {
			op: "inc",
			path: tostring(path),
			delta: delta,
			value: newVal,
		});

		if (opts?.save) {
			prof.Save();
		}

		return newVal;
	}

	public Patch(player: Player, steps: PatchStep[], opts?: SetOptions): void {
		const prof = this.profiles.get(player);
		if (!prof) return;

		steps.forEach((step) => {
			if (step.op === "set") {
				this.setAtPath(prof.Data, step.path, step.value);
			} else if (step.op === "inc") {
				this.incrementAtPath(prof.Data, step.path, step.delta ?? 0);
			}
		});

		this.broadcast(player, {
			op: "patch",
			steps: steps,
		});

		if (opts?.save) {
			prof.Save();
		}
	}

	public AllowClientWrite(path: PathInput, validator?: ValidatorFunction): void {
		this.clientEditable.set(tostring(path), validator ?? true);
	}

	/**
	 * Register a callback to be fired when a player's data is ready
	 * Returns an RBXScriptConnection that can be disconnected
	 */
	public OnDataReady(
		player: Player,
		callback: (player: Player, profile: Profile<T>) => void,
	): RBXScriptConnection {
		assert(typeIs(player, "Instance") && player.IsA("Player"), "OnDataReady expects a Player");
		assert(typeIs(callback, "function"), "OnDataReady expects a function");

		const prof = this.profiles.get(player);
		if (prof && prof.Data) {
			// Already ready → fire on next tick
			task.defer(() => callback(player, prof));

			// Return a dummy connection that does nothing when disconnected
			return {
				Connected: true,
				Disconnect() {},
			} as RBXScriptConnection;
		}

		let list = this.readyWaiters.get(player);
		if (!list) {
			list = [];
			this.readyWaiters.set(player, list);
		}

		const entry: ReadyWaiterEntry<T> = { cb: callback, disconnected: false };
		list.push(entry);

		// Return a connection-like object
		return {
			Connected: true,
			Disconnect() {
				entry.disconnected = true;
			},
		} as RBXScriptConnection;
	}

	/**
	 * Cleanup all connections (useful for testing or module unloading)
	 */
	public Destroy(): void {
		this.connections.forEach((connection) => connection.Disconnect());
		this.connections.clear();

		// Release all profiles
		this.profiles.forEach((_, player) => this.releasePlayer(player));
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
	 * Example: getAtPath(data, "player.stats.coins") -> data.player.stats.coins
	 */
	private getAtPath(root: Profile<T>["Data"], path: PathInput): unknown {
		const keys = this.normalizePath(path);
		
		return keys.reduce<unknown>((cursor, key) => {
			if (!typeIs(cursor, "table")) {
				return undefined;
			}
			return (cursor as Record<string | number, unknown>)[key];
		}, root);
	}

	/**
	 * Sets a value in a nested object using a path
	 * Example: setAtPath(data, "player.stats.coins", 100) -> data.player.stats.coins = 100
	 * Creates intermediate objects if they don't exist
	 */
	private setAtPath(root: Profile<T>["Data"], path: PathInput, value: unknown): void {
		const keys = this.normalizePath(path);
		
		// replace the slice function
		// Navigate to the parent object, creating intermediate objects as needed
		// fix type errors
		const parent = keys.reduce<Record<string, any>>((cursor, key, index) => {
			const keyStr = tostring(key);
			if (index === keys.size() - 1) return cursor; // Skip last key	
			if (!typeIs(cursor[keyStr], "table")) {
				cursor[keyStr] = {};
			}
			return cursor[keyStr] as Record<string, any>;
		}, root as Record<string, any>);

		// Set the final value
		const lastKey = keys[keys.size() - 1];
		parent[tostring(lastKey)] = value;
	}
	/**
	 * Increments a numeric value at a path
	 * If the value doesn't exist or isn't a number, it starts from 0
	 */
	private incrementAtPath(root: Profile<T>["Data"], path: PathInput, delta: number): number {
		const numDelta = tonumber(delta) ?? 0;
		const current = this.getAtPath(root, path);
		const currentNum = typeIs(current, "number") ? current : 0;
		const newValue = currentNum + numDelta;
		this.setAtPath(root, path, newValue);
		return newValue;
	}

	// ========================================================================
	// PRIVATE SETUP METHODS
	// ========================================================================

	private getOrCreateRemotesFolder(): Folder {
		let folder = ReplicatedStorage.FindFirstChild("ProfileRemotes") as Folder | undefined;
		if (!folder) {
			folder = new Instance("Folder");
			folder.Name = "ProfileRemotes";
			folder.Parent = ReplicatedStorage;
		}
		return folder;
	}

	private getOrCreateRemoteFunction(name: string): RemoteFunction {
		let remote = this.remotesFolder.FindFirstChild(name) as RemoteFunction | undefined;
		if (!remote) {
			remote = new Instance("RemoteFunction");
			remote.Name = name;
			remote.Parent = this.remotesFolder;
		}
		return remote;
	}

	private getOrCreateRemoteEvent(name: string): RemoteEvent {
		let remote = this.remotesFolder.FindFirstChild(name) as RemoteEvent | undefined;
		if (!remote) {
			remote = new Instance("RemoteEvent");
			remote.Name = name;
			remote.Parent = this.remotesFolder;
		}
		return remote;
	}

	private setupRemoteHandlers(): void {
		// Snapshot request handler
		this.snapshotRF.OnServerInvoke = (plr: Player) => {
			const prof = this.profiles.get(plr);
			return prof?.Data;
		};

		// Client change request handler
		const conn = this.clientReqRE.OnServerEvent.Connect((plr: Player, patch: unknown) => {
			this.applyPatchFromClient(plr, patch as PatchMessage);
		});
		this.connections.push(conn);
	}

	private setupPlayerLifecycle(): void {
		// Handle existing players
		Players.GetPlayers().forEach((player) => this.loadPlayer(player));

		// Handle new players
		const conn1 = Players.PlayerAdded.Connect((player) => {
			this.loadPlayer(player);
		});
		this.connections.push(conn1);

		// Handle leaving players
		const conn2 = Players.PlayerRemoving.Connect((player) => {
			this.releasePlayer(player);
		});
		this.connections.push(conn2);

		// Handle game shutdown
		game.BindToClose(() => {
			this.profiles.forEach((_, player) => this.releasePlayer(player));
		});
	}

	private getKey(userId: number): string {
		return tostring(userId);
	}

	private loadPlayer(player: Player): void {
		const profile = this.store.StartSessionAsync(this.getKey(player.UserId)) as Profile<T>;
		if (!profile) return;

		// Reconcile to fill in missing keys from template updates
		profile.Reconcile();

		this.profiles.set(player, profile);
		this.fireReady(player);
	}

	private releasePlayer(player: Player): void {
		const profile = this.profiles.get(player);
		if (profile) {
			profile.EndSession();
			this.profiles.delete(player);
		}
		this.readyWaiters.delete(player);
	}

	private fireReady(player: Player): void {
		const prof = this.profiles.get(player);
		const list = this.readyWaiters.get(player);
		if (!list || !prof) return;

		this.readyWaiters.delete(player); // One-shot

		list
			.filter((entry) => !entry.disconnected)
			.forEach((entry) => {
				task.spawn(() => entry.cb(player, prof));
			});
	}

	private broadcast(player: Player, patch: PatchMessage): void {
		this.changeRE.FireClient(player, patch);
	}

	private applyPatchFromClient(player: Player, patch: PatchMessage): void {
		if (!typeIs(patch, "table")) return;

		const prof = this.profiles.get(player);
		if (!prof) return;

		const isAllowed = (
			path: PathInput,
			newValue: unknown,
			oldValue: unknown,
			step: PatchStep | PatchMessage,
		): boolean => {
			const rule = this.clientEditable.get(tostring(path));
			if (rule === undefined) return false;
			if (typeIs(rule, "function")) {
				return rule(player, oldValue, newValue, step);
			}
			return rule === true;
		};

		if (patch.op === "set" && patch.path !== undefined) {
			const old = this.getAtPath(prof.Data, patch.path);
			if (!isAllowed(patch.path, patch.value, old, patch)) return;

			this.setAtPath(prof.Data, patch.path, patch.value);
			this.broadcast(player, {
				op: "set",
				path: tostring(patch.path),
				value: patch.value,
			});
		} else if (patch.op === "inc" && patch.path !== undefined) {
			const old = this.getAtPath(prof.Data, patch.path);
			const oldNum = typeIs(old, "number") ? old : 0;
			const newVal = oldNum + (tonumber(patch.delta) ?? 0);

			if (!isAllowed(patch.path, newVal, old, patch)) return;

			this.setAtPath(prof.Data, patch.path, newVal);
			this.broadcast(player, {
				op: "inc",
				path: tostring(patch.path),
				delta: patch.delta,
				value: newVal,
			});
		} else if (patch.op === "patch" && typeIs(patch.steps, "table")) {
			const allowedSteps: PatchStep[] = [];

			patch.steps.forEach((step) => {
				const old = this.getAtPath(prof.Data, step.path);
				let ok = false;

				if (step.op === "set") {
					ok = isAllowed(step.path, step.value, old, step);
					if (ok) {
						this.setAtPath(prof.Data, step.path, step.value);
						allowedSteps.push(step);
					}
				} else if (step.op === "inc") {
					const oldNum = typeIs(old, "number") ? old : 0;
					const nv = oldNum + (tonumber(step.delta) ?? 0);
					ok = isAllowed(step.path, nv, old, step);
					if (ok) {
						this.incrementAtPath(prof.Data, step.path, step.delta ?? 0);
						allowedSteps.push(step);
					}
				}
			});

			if (allowedSteps.size() > 0) {
				this.broadcast(player, {
					op: "patch",
					steps: allowedSteps,
				});
			}
		}
	}
}

// export default Bridge;