import DataService from "./DataStorage/DataService";
import { Players } from "@rbxts/services";

DataService.Init();

Players.PlayerAdded.Connect((player) => {
    task.wait(5);
    DataService.Increment(player, "coins", 10);
});