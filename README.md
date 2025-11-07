# ProfileStore Data Saving System

A robust, client-server data persistence system for Roblox games built on top of the ProfileStore module. This system provides real-time data synchronization between server and client with built-in session locking, auto-saving, and change tracking.

## Table of Contents

- [How It Works](#how-it-works)
- [Architecture Overview](#architecture-overview)
- [Setup & Installation](#setup--installation)
- [Server-Side Usage](#server-side-usage)
- [Client-Side Usage](#client-side-usage)
- [API Reference](#api-reference)
- [Event Hooks](#event-hooks)
- [Best Practices](#best-practices)
- [Common Use Cases](#common-use-cases)
- [Troubleshooting](#troubleshooting)

---

## How It Works

### Core Concepts

1. **ProfileStore (Lua)**: The foundation layer that handles DataStore operations, session locking, and auto-saving
2. **Bridge (Server)**: TypeScript wrapper that manages profiles and provides a clean API for data manipulation
3. **DataService (Server)**: High-level service providing convenient methods and change events
4. **ClientProfile (Client)**: Client-side mirror that receives real-time updates from the server

### Data Flow

```
Server DataStore → ProfileStore → Bridge → DataService → RemoteEvents → ClientProfile → Client Code
                      ↓                                       ↓
                  Auto-save                            Change Events
```

When a player joins:
1. Server loads their profile using ProfileStore
2. Bridge manages the profile and sets up change tracking
3. Client requests initial snapshot via RemoteFunction
4. Server broadcasts changes to client via RemoteEvent
5. Data auto-saves periodically and on session end

---

## Architecture Overview

### File Structure

```
shared/
  DataStorage/
    ProfileStore.lua          # Core ProfileStore module (Luau)
    ProfileStore.d.ts         # TypeScript definitions
    Bridge.Class.ts           # Server-side profile manager
    ClientProfile.Class.ts    # Client-side data mirror
server/
  DataStorage/
    DataService.ts           # High-level server API
client/
  main.client.ts             # Client initialization
```

---

## Setup & Installation

### 1. Define Your Data Template

In `server/DataStorage/DataService.ts`:

```typescript
export type ProfileData = {
    cash: number;
    spinCount: number;
    lastSpinTime?: number;
    codes: string[];
    finish_tutorial: boolean;
    settings: { music: boolean };
}

const TEMPLATE: ProfileData = {
    cash: 50,
    spinCount: 100,
    lastSpinTime: undefined,
    codes: [],
    finish_tutorial: false,
    settings: { music: true },
};
```

### 2. Initialize DataService (Server)

In your server entry point:

```typescript
import DataService from "./DataStorage/DataService";

DataService.Init();
```

### 3. Initialize ClientProfile (Client)

In your client entry point:

```typescript
import ClientProfile from "shared/DataStorage/ClientProfile.Class";

const profile = new ClientProfile();
```

---

## Server-Side Usage

### Basic Operations

#### Get Player Data

```typescript
import DataService from "server/DataStorage/DataService";

// Get the entire data object
const data = DataService.GetData(player);
if (data) {
    print(`Player has ${data.cash} cash`);
}
```

#### Set a Value

```typescript
// Set a value at a specific path
DataService.Set(player, "cash", 100);

// Nested paths work too
DataService.Set(player, "settings.music", false);

// Force immediate save (optional)
DataService.Set(player, "cash", 100, { save: true });
```

#### Increment a Value

```typescript
// Add 50 to cash
const newAmount = DataService.Increment(player, "cash", 50);
print(`New cash amount: ${newAmount}`);

// With immediate save
DataService.Increment(player, "cash", 50, { save: true });

// Decrement by using negative numbers
DataService.Increment(player, "cash", -25);
```

#### Batch Updates (Patch)

```typescript
import { PatchStep } from "shared/DataStorage/Bridge.Class";

const steps: PatchStep[] = [
    { op: "set", path: "cash", value: 200 },
    { op: "inc", path: "spinCount", delta: -1 },
    { op: "set", path: "settings.music", value: true }
];

DataService.Patch(player, steps, { save: true });
```

### Waiting for Data Ready

```typescript
// Method 1: Direct callback
DataService.OnDataReady(player, (plr, profile) => {
    print(`Data ready for ${plr.Name}`);
    const data = profile.Data;
    print(`Starting cash: ${data.cash}`);
});

// Method 2: Signal-style with Connect
DataService.OnDataReady(player).Connect((plr, profile) => {
    print(`Data ready for ${plr.Name}`);
});

// Method 3: One-time connection
DataService.OnDataReady(player).Once((plr, profile) => {
    print(`Data loaded once for ${plr.Name}`);
});
```

### Listening to Changes

```typescript
// Subscribe to all data changes for all players
DataService.OnChanged((player, patch) => {
    if (patch.op === "inc") {
        print(`${player.Name} changed ${patch.path} by ${patch.delta}`);
    } else if (patch.op === "set") {
        print(`${player.Name} set ${patch.path} to ${patch.value}`);
    }
});
```

---

## Client-Side Usage

### Basic Operations

#### Get Current Data

```typescript
import ClientProfile from "shared/DataStorage/ClientProfile.Class";

const profile = new ClientProfile();

// Wait for data to load
task.wait(1);

const data = profile.Get();
if (data) {
    const cash = data.get("cash");
    print(`You have ${cash} cash`);
}
```

#### Listen to Changes

```typescript
profile.OnChanged((patch) => {
    if (patch.op === "inc" && patch.path === "cash") {
        print(`Cash changed by ${patch.delta}!`);
        updateCashUI(patch.value as number);
    }
});
```

#### Request Changes (If Allowed)

If the server has whitelisted a path for client writes:

```typescript
// Request to set a value
profile.Set("settings.music", true);

// Request to increment
profile.Increment("some.path", 10);
```

**Important**: Client changes only work if the server explicitly allows them using `AllowClientWrite`.

---

## API Reference

### Server - DataService

| Method | Parameters | Returns | Description |
|--------|-----------|---------|-------------|
| `Init()` | - | `void` | Initialize the data system (call once on server start) |
| `GetData(player)` | `player: Player` | `ProfileData \| undefined` | Get player's current data |
| `GetProfile(player)` | `player: Player` | `Profile \| undefined` | Get raw ProfileStore profile object |
| `Set(player, path, value, opts?)` | `player: Player`<br>`path: string`<br>`value: unknown`<br>`opts?: {save?: boolean}` | `void` | Set a value at path |
| `Increment(player, path, delta, opts?)` | `player: Player`<br>`path: string`<br>`delta: number`<br>`opts?: {save?: boolean}` | `number \| undefined` | Increment a numeric value |
| `Patch(player, steps, opts?)` | `player: Player`<br>`steps: PatchStep[]`<br>`opts?: {save?: boolean}` | `void` | Apply multiple changes atomically |
| `OnDataReady(player)` | `player: Player` | Signal object | Get signal for when player data is ready |
| `OnDataReady(player, callback)` | `player: Player`<br>`callback: Function` | `RBXScriptConnection` | Direct callback when data is ready |
| `OnChanged(callback)` | `callback: Function` | `RBXScriptConnection` | Listen to all data changes |

### Server - Bridge

| Method | Parameters | Returns | Description |
|--------|-----------|---------|-------------|
| `AllowClientWrite(path, validator?)` | `path: string`<br>`validator?: Function` | `void` | Whitelist a path for client writes |

Example validator:

```typescript
DataService.Profiles?.AllowClientWrite(
    "settings.music", 
    (player, oldValue, newValue, step) => {
        // Only allow boolean values
        return typeIs(newValue, "boolean");
    }
);
```

### Client - ClientProfile

| Method | Parameters | Returns | Description |
|--------|-----------|---------|-------------|
| `Get()` | - | `Map<string, unknown> \| undefined` | Get current data mirror |
| `OnChanged(callback)` | `callback: Function` | `RBXScriptConnection` | Listen to server changes |
| `Set(path, value)` | `path: string`<br>`value: unknown` | `void` | Request server to set value (if allowed) |
| `Increment(path, delta)` | `path: string`<br>`delta: number` | `void` | Request server to increment (if allowed) |
| `Destroy()` | - | `void` | Cleanup connections |

---

## Event Hooks

### Server Events

#### Profile Lifecycle (ProfileStore)

```typescript
const profile = DataService.GetProfile(player);

// Before any save
profile.OnSave.Connect(() => {
    print("About to save data");
});

// Before the final save (session ending)
profile.OnLastSave.Connect((reason) => {
    print(`Final save because: ${reason}`);
    // reason: "Manual" | "External" | "Shutdown"
});

// After successful save
profile.OnAfterSave.Connect((lastSavedData) => {
    print("Data saved successfully");
});

// When session ends
profile.OnSessionEnd.Connect(() => {
    print("Profile session ended");
});
```

#### Module-Level Events (ProfileStore)

```typescript
import ProfileStore from "shared/DataStorage/ProfileStore";

// DataStore errors
ProfileStore.OnError.Connect((message, storeName, profileKey) => {
    warn(`DataStore error: ${message}`);
});

// Profile overwrites (corruption recovery)
ProfileStore.OnOverwrite.Connect((storeName, profileKey) => {
    warn(`Profile overwritten: ${storeName}/${profileKey}`);
});

// Critical state toggle
ProfileStore.OnCriticalToggle.Connect((isCritical) => {
    if (isCritical) {
        warn("System entered critical state!");
    }
});
```

### Client Events

```typescript
const profile = new ClientProfile();

// Listen to any data change from server
profile.OnChanged((patch) => {
    if (patch.op === "set") {
        print(`Value set: ${patch.path} = ${patch.value}`);
    } else if (patch.op === "inc") {
        print(`Value incremented: ${patch.path} by ${patch.delta}`);
    } else if (patch.op === "patch") {
        print(`Batch update with ${patch.steps?.length} steps`);
    }
});
```

---

## Best Practices

### 1. Always Check for Data Availability

```typescript
// ❌ Bad
const data = DataService.GetData(player);
print(data.cash); // May error if data not loaded

// ✅ Good
const data = DataService.GetData(player);
if (data) {
    print(data.cash);
}

// ✅ Better - wait for ready
DataService.OnDataReady(player, (plr, profile) => {
    print(profile.Data.cash);
});
```

### 2. Use Paths for Nested Data

```typescript
// ✅ Clean
DataService.Set(player, "settings.music", true);
DataService.Set(player, "inventory.weapons.sword", { damage: 10 });

// ❌ Avoid direct manipulation
const data = DataService.GetData(player);
if (data) {
    data.settings.music = true; // Won't trigger events or client sync
}
```

### 3. Batch Related Changes

```typescript
// ✅ Good - atomic update
DataService.Patch(player, [
    { op: "inc", path: "cash", delta: 100 },
    { op: "inc", path: "xp", delta: 50 },
    { op: "set", path: "lastReward", value: os.time() }
]);

// ❌ Less efficient
DataService.Increment(player, "cash", 100);
DataService.Increment(player, "xp", 50);
DataService.Set(player, "lastReward", os.time());
```

### 4. Use `save: true` Sparingly

```typescript
// Auto-save happens periodically - don't force unless critical
DataService.Increment(player, "cash", 100); // Auto-saved later

// Only force for important events
DataService.Set(player, "purchasedGamepass", true, { save: true });
```

### 5. Validate Client Writes

```typescript
// ✅ Good - strict validation
DataService.Profiles?.AllowClientWrite(
    "settings.volume",
    (player, oldValue, newValue) => {
        return typeIs(newValue, "number") 
            && newValue >= 0 
            && newValue <= 100;
    }
);

// ⚠️ Risky - allows any value
DataService.Profiles?.AllowClientWrite("settings.volume");
```

### 6. Handle Profile Load Failures

```typescript
Players.PlayerAdded.Connect((player) => {
    const connection = DataService.OnDataReady(player, (plr, profile) => {
        // Data loaded successfully
        print(`Welcome back! Cash: ${profile.Data.cash}`);
    });

    // Timeout if data doesn't load
    task.delay(30, () => {
        if (!DataService.GetData(player)) {
            player.Kick("Failed to load data. Please rejoin.");
        }
    });
});
```

---

## Common Use Cases

### Example: Currency System

```typescript
// Award currency
function awardCash(player: Player, amount: number) {
    const newAmount = DataService.Increment(player, "cash", amount);
    if (newAmount !== undefined) {
        // Update UI, send notification, etc.
        replicateToClient(player, "CashUpdated", newAmount);
    }
}

// Purchase system
function purchaseItem(player: Player, itemPrice: number) {
    const data = DataService.GetData(player);
    if (!data) return false;
    
    if (data.cash >= itemPrice) {
        DataService.Increment(player, "cash", -itemPrice, { save: true });
        return true;
    }
    return false;
}
```

### Example: Settings System

```typescript
// Server - allow client to edit settings
DataService.Profiles?.AllowClientWrite("settings.music", (_, __, newValue) => 
    typeIs(newValue, "boolean")
);

// Client - toggle music
function toggleMusic() {
    const profile = new ClientProfile();
    const data = profile.Get();
    const currentSetting = data?.get("settings")?.get("music");
    profile.Set("settings.music", !currentSetting);
}
```

---

## Troubleshooting

### Data Not Loading

- Ensure `DataService.Init()` is called on server startup
- Check Studio API access (Edit → Game Settings → Security → Enable Studio Access to API Services)
- Check console for ProfileStore errors

### Changes Not Syncing to Client

- Verify RemoteEvents exist in ReplicatedStorage.ProfileRemotes
- Use `DataService.Set/Increment/Patch` methods (not direct data manipulation)
- Check client initialized `ClientProfile` class

### Client Write Rejected

- Confirm path is whitelisted with `AllowClientWrite`
- Check validator function returns `true`
- Verify client is sending correct data types

---

This system provides a complete, production-ready data persistence solution with real-time synchronization, automatic saving, and comprehensive event hooks for any use case.
