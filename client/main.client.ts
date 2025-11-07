import ClientProfile from "shared/DataStorage/ClientProfile.Class";

let test = new ClientProfile();

task.wait(1);

test.OnChanged((patch) => {
	print(patch);
});