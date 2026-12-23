import argparse
import json
from app.services import notifications as alerts


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["history", "retry", "test-windows", "test-email"])
    action = parser.parse_args().action
    if action.startswith("test-"):
        channel = action.split("-")[1]
        if channel == "email" and not alerts.CONFIG.exists():
            parser.error("Run configure_mail.ps1 first")
        event = alerts.record(alerts.now()[:10], alerts.now(), "TEST",
                              "FishGuard notification test. No action required.", channels=[channel])
        alerts.deliver(event)
    elif action == "retry":
        alerts.deliver()
        return
    print(json.dumps(alerts.history(), indent=2))


if __name__ == "__main__":
    main()
