//[[
/*
    DataService.ts
    Side: Shared (Client + Server)
    Description: Profile bridge wrapper with change signal + helpers.
    Dependencies: Bridge (ReplicatedStorage/Classes/DataServices/Bridge)
*/

import { Players, ReplicatedStorage, ServerScriptService } from "@rbxts/services";
import Bridge, {PatchStep} from "shared/DataStorage/Bridge.Class"
import ProfileStore from "shared/DataStorage/ProfileStore";

// If your loader sets these globals, use them. Otherwise RunService guards can be added.
// eslint-disable-next-line @typescript-eslint/no-unused-vars

/** Shape of a player's saved data (matches your TEMPLATE) */
export type ProfileData = {
	cash: number;
	spinCount: number;
	lastSpinTime?: number; // nil in Lua -> undefined in TS
	codes: string[];
	finish_tutorial: boolean;
	settings: { music: boolean };
}


type Profile = ProfileStore.Profile<ProfileData>;

/** Server-side patch events that DataService emits */
type PatchEvent =
	| { op: "set"; path: string; value: unknown }
	| { op: "inc"; path: string; delta: number; value: number }
	| { op: "patch"; steps: unknown[] };

/** Minimal interface the Bridge must satisfy (as used here) */

type PendingWaiter = {
	player: Player;
	cb: (plr: Player, profile: Profile ) => void;
	disconnected: boolean;
};

const Changed = new Instance("BindableEvent");

/** DataService singleton object (Lua-style module parity) */
const DataService = new (class {
	private _inited = false;
	private _pendingReadyWaiters?: PendingWaiter[];

	/** Exposed for low-level access by other systems */
	public Profiles?: Bridge<ProfileData>;

	/** Emits: (player: Player, patch: PatchEvent) */
	public readonly Changed = Changed;

	/** Initialize once from both sides (server does the heavy lifting). */
	public Init(): boolean | void {
		if (this._inited) return;
		this._inited = true;

		// Define your template once; ProfileStore will use it for new players.

        const TEMPLATE: ProfileData = {
			cash: 50,
			spinCount: 100,
			lastSpinTime: undefined,
			codes: [],
			finish_tutorial: false,
			settings: { music: true },
		};

		// Server creates the Bridge store; client path is a no-op (replicated-first pattern).
			// Create the bridge (under the hood it uses your ProfileStore impl)
			const profiles = new Bridge<ProfileData>("i1", TEMPLATE);
			this.Profiles = profiles;

			// Flush any queued OnDataReady waiters that subscribed before Init()
			if (this._pendingReadyWaiters) {
				for (const e of this._pendingReadyWaiters) {
					if (!e.disconnected) {
						profiles.OnDataReady(e.player, e.cb);
					}
				}
				this._pendingReadyWaiters = undefined;
			}

			// Only allow client to tweak settings (booleans). Money stays server-only.
			// profiles.AllowClientWrite("settings.music", (_plr, _old, newValue) => typeIs(newValue, "boolean"));

		return true;
	}

	/** Nothing async to start right now; kept for parity/loader compatibility. */
	public Start(): void {
		// no-op
	}

	// ========= Convenience getters =========

	public GetData(plr: Player): ProfileData | undefined {
		return this.Profiles?.GetData(plr) as ProfileData;
	}

	public GetProfile(plr: Player): unknown {
		return this.Profiles?.GetProfile(plr);
	}

	// ========= Mutation helpers (also emit server-side change events) =========

	public Set(plr: Player, path: string, value: unknown, opts?: Record<string, unknown>): void {
		if (!this.Profiles) return;
		this.Profiles.Set(plr, path, value, opts);
		this.Changed.Fire(plr, { op: "set", path, value } satisfies PatchEvent);
	}

	public Increment(plr: Player, path: string, delta: number, opts?: Record<string, unknown>): number | undefined {
		if (!this.Profiles) return;
		const newVal = this.Profiles.Increment(plr, path, delta, opts);
        if (newVal !== undefined) {
			this.Changed.Fire(plr, { op: "inc", path, delta, value: newVal } satisfies PatchEvent);
		}
		return newVal;
	}

	public Patch(plr: Player, steps: PatchStep[], opts?: Record<string, unknown>): void {
		if (!this.Profiles) return;
		this.Profiles.Patch(plr, steps, opts);
		this.Changed.Fire(plr, { op: "patch", steps } satisfies PatchEvent);
	}

	/** Subscribe: DataService.OnChanged(cb) -> RBXScriptConnection */
	public OnChanged(cb: (player: Player, patch: PatchEvent) => void): RBXScriptConnection {
		return this.Changed.Event.Connect(cb);
	}

	// ========= OnDataReady with signal wrapper =========
	public OnDataReady(plr: Player): {
		Connect: (cb: (plr: Player,profile: Profile) => void) => RBXScriptConnection;
		Once: (cb: (plr: Player,profile: Profile) => void) => RBXScriptConnection;
	};
	public OnDataReady(plr: Player, callback: (plr: Player, profile: Profile) => void): RBXScriptConnection;
	public OnDataReady(
		plr: Player,
		callback?: (plr: Player,profile: Profile) => void,
	):
		| RBXScriptConnection
		| { Connect: (cb: (plr: Player,profile: Profile) => void) => RBXScriptConnection; Once: (cb: (plr: Player, profile: Profile) => void) => RBXScriptConnection } {
		assert(plr.IsA("Player"), "OnDataReady expects a Player");

		// If no callback is provided, return a tiny signal-like wrapper with :Connect / :Once
		if (callback === undefined) {
			return {
				Connect: (cb) => this.OnDataReady(plr, cb),
				Once: (cb) => {
					let conn: RBXScriptConnection | undefined;
					conn = this.OnDataReady(plr, (p, profile) => {
						if (conn) conn.Disconnect();
						cb(p, profile);
					});
					return conn!;
				},
			};
		}

		// If Bridge already exists, delegate now.
		if (this.Profiles) {
			return this.Profiles.OnDataReady(plr, callback);
		}

		// Otherwise queue until Init() is called (server-side).
		const list = (this._pendingReadyWaiters ??= []);
		const entry: PendingWaiter = { player: plr, cb: callback, disconnected: false };
		list.push(entry);

		let disconnected = false;
		return {
			Disconnect: function () {
				if (disconnected) return;
				disconnected = true;
				entry.disconnected = true;
			},
		} as RBXScriptConnection;
	}
})();

// export = DataService;
export default DataService;
