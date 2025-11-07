// ProfileStore.d.ts
// Typings for the Luau ProfileStore module you posted.
// Place this file next to ProfileStore.lua (same folder). If the Lua file is `init.lua`, name this `index.d.ts`.

// Core helpers
type Connection = { Disconnect(): void };

// Matches Luau: "Manual" | "External" | "Shutdown"
type SaveReason = "Manual" | "External" | "Shutdown";

// Matches module's DataStoreState
type DataStoreAccessState = "NotReady" | "NoInternet" | "NoAccess" | "Access";

// Recursive JSON-like shape + Luau buffer
export type JSONAcceptable =
	| number
	| string
	| boolean
	| buffer
	| ReadonlyArray<JSONAcceptable>
	| { readonly [k: string]: JSONAcceptable };

// Minimal signal shapes used by the module
export interface Signal0 {
	Connect(listener: () => void): Connection;
}
export interface Signal1<T> {
	Connect(listener: (arg: T) => void): Connection;
}

// -------- Profiles --------

export interface Profile<T> {
	// When active, changes are guaranteed to save
	Data: T & JSONAcceptable;

	// Read-only mirrors
	readonly LastSavedData: T & JSONAcceptable;
	readonly FirstSessionTime: number; // os.time()
	readonly SessionLoadCount: number;
	readonly Session?: { PlaceId: number; JobId: string };

	// Extra metadata
	RobloxMetaData: JSONAcceptable;
	readonly UserIds: ReadonlyArray<number>;
	KeyInfo: DataStoreKeyInfo;

	// Signals
	OnSave: Signal0;
	OnLastSave: { Connect(listener: (reason: SaveReason) => void): Connection };
	OnSessionEnd: Signal0;
	OnAfterSave: { Connect(listener: (lastSavedData: T & JSONAcceptable) => void): Connection };

	// Identity
	readonly ProfileStore: ProfileStore<T>;
	readonly Key: string;

	// Methods
	IsActive(): boolean; // "true" => changes to Data are guaranteed to save (until code yields)
	Reconcile(): void; // fill missing string keys from template
	EndSession(): void; // call when done (e.g. on player leaving)
	AddUserId(userId: number): void; // GDPR association
	RemoveUserId(userId: number): void; // safe removal
	MessageHandler(fn: (message: JSONAcceptable, processed: () => void) => void): void;
	Save(): void; // immediate UpdateAsync if active
	SetAsync(): void; // view-mode force save (GetAsync/VersionQuery profiles)
}

export interface VersionQuery<T> {
	// Yields; returns previous versions as view-mode profiles
	NextAsync(): Profile<T> | undefined;
}

// -------- Stores --------

interface StartParams {
	Steal?: boolean;
	Cancel?: () => boolean;
}

interface ProfileStoreStandard<T> {
	readonly Name: string;
    
	StartSessionAsync(profileKey: string, params?: StartParams): Profile<T> | undefined;
	MessageAsync(profileKey: string, message: JSONAcceptable): boolean;
	GetAsync(profileKey: string, version?: string): Profile<T> | undefined; // view-mode
	VersionQuery(
		profileKey: string,
		sortDirection?: Enum.SortDirection,
		minDate?: DateTime | number,
		maxDate?: DateTime | number,
	): VersionQuery<T>;
	RemoveAsync(profileKey: string): boolean; // irrevocable
}

export type ProfileStore<T> = ProfileStoreStandard<T> & {
	// Mock reflects methods but targets mock datastore
	readonly Mock: ProfileStoreStandard<T>;
};

export type ConstantName =
	| "AUTO_SAVE_PERIOD"
	| "LOAD_REPEAT_PERIOD"
	| "FIRST_LOAD_REPEAT"
	| "SESSION_STEAL"
	| "ASSUME_DEAD"
	| "START_SESSION_TIMEOUT"
	| "CRITICAL_STATE_ERROR_COUNT"
	| "CRITICAL_STATE_ERROR_EXPIRE"
	| "CRITICAL_STATE_EXPIRE"
	| "MAX_MESSAGE_QUEUE";

export interface ProfileStoreModule {
	// Module-level state
	IsClosing: boolean;
	IsCriticalState: boolean;
	OnError: { Connect(listener: (message: string, storeName: string, profileKey: string) => void): Connection };
	OnOverwrite: { Connect(listener: (storeName: string, profileKey: string) => void): Connection };
	OnCriticalToggle: { Connect(listener: (isCritical: boolean) => void): Connection };
	DataStoreState: DataStoreAccessState;

	// Construction & config
	New<T>(this: void, storeName: string, template?: T & JSONAcceptable): ProfileStore<T>;
	SetConstant(name: ConstantName, value: number): void;
}

// Export-assignment form recommended by roblox-ts for Luau modules
// (so you can `import ProfileStore from "./ProfileStore"`).
declare const ProfileStore: ProfileStoreModule;