-- For GitHub's test Macs only: answers "Allow" to the questions macOS asks while the
-- start-to-finish test runs (finding devices on the network, hearing the Mac's sound).
-- They would cover the test window. Nobody's own Mac should run this.
repeat 400 times
	try
		tell application "System Events"
			repeat with p in (every process whose name is "UserNotificationCenter")
				repeat with w in (every window of p)
					click (first button of w whose name is "Allow")
				end repeat
			end repeat
		end tell
	end try
	delay 0.7
end repeat
