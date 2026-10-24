#!/usr/bin/env python3
"""Build and sign the "Worthnook Capture" shortcut that the app and the docs hand out.

The shortcut holds two Message triggers (debited, credited) and one Capture Bank Message
action fed by the trigger's message. Run it again after the team ID or the intent changes:

    python3 ios/scripts/build-capture-shortcut.py

Signing goes through Apple's service (`shortcuts sign --mode anyone`), so it needs macOS and a network.
"""

import plistlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
NAME = "Worthnook Capture.shortcut"
OUTPUTS = [
    ROOT / "ios/Worthnook/Intents" / NAME,
    ROOT / "website/public/docs/assets/ios" / NAME,
]
BUNDLE_ID = "dev.mrkaran.worthnook"
INTENT_ID = "CaptureBankMessageIntent"
WORDS = ["debited", "credited"]
SIGN_ATTEMPTS = 3


def team_id() -> str:
    project = (ROOT / "ios/Worthnook.xcodeproj/project.pbxproj").read_text()
    teams = set(re.findall(r"DEVELOPMENT_TEAM = (\w+);", project))
    if len(teams) != 1:
        sys.exit(f"expected one development team in the project, found {sorted(teams)}")
    return teams.pop()


def message_trigger(word: str) -> dict:
    # The same shape Shortcuts stores for "Message contains <word>"; a fixed UUID keeps the source stable.
    return {
        "WFTriggerIdentifier": "WFMessageTrigger",
        "WFTriggerUUID": str(uuid.uuid5(uuid.NAMESPACE_URL, f"worthnook-capture:{word}")).upper(),
        "WFTriggerSerializedParameters": {
            "WFMessageConditions": {
                "WFSerializationType": "WFContentPredicateTableTemplate",
                "Value": {
                    "WFActionParameterFilterPrefix": 1,
                    "WFContentPredicateBoundedDate": False,
                    "WFActionParameterFilterTemplates": [
                        {"Operator": 1, "Property": "Message", "Removable": False, "Values": {"Text": word}}
                    ],
                },
            }
        },
    }


def trigger_message(property_name: str) -> dict:
    attachment = {
        "Type": "TriggerOutput",
        "TriggerIdentifier": "WFMessageTrigger",
        "Aggrandizements": [{"Type": "WFPropertyVariableAggrandizement", "PropertyName": property_name}],
    }
    return {
        "WFSerializationType": "WFTextTokenString",
        "Value": {"string": "￼", "attachmentsByRange": {"{0, 1}": attachment}},
    }


def workflow(team: str) -> dict:
    return {
        "WFWorkflowClientVersion": "4000",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 431817727, "WFWorkflowIconGlyphNumber": 61440},
        "WFWorkflowImportQuestions": [],
        "WFWorkflowTypes": [],
        "WFWorkflowInputContentItemClasses": ["WFStringContentItem"],
        "WFWorkflowOutputContentItemClasses": [],
        "WFWorkflowHasShortcutInputVariables": False,
        "WFWorkflowTriggers": [message_trigger(word) for word in WORDS],
        "WFWorkflowActions": [
            {
                "WFWorkflowActionIdentifier": f"{BUNDLE_ID}.{INTENT_ID}",
                "WFWorkflowActionParameters": {
                    "AppIntentDescriptor": {
                        "AppIntentIdentifier": INTENT_ID,
                        "BundleIdentifier": BUNDLE_ID,
                        "Name": "Worthnook",
                        "TeamIdentifier": team,
                    },
                    "messageText": trigger_message("Content"),
                    "sender": trigger_message("Sender"),
                    "ShowWhenRun": False,
                },
            }
        ],
    }


def sign(unsigned: Path, signed: Path) -> None:
    # Apple's signing service sometimes answers 500; a retry clears it.
    for attempt in range(1, SIGN_ATTEMPTS + 1):
        result = subprocess.run(
            ["shortcuts", "sign", "--mode", "anyone", "--input", str(unsigned), "--output", str(signed)],
            capture_output=True, text=True, timeout=120,
        )
        if result.returncode == 0 and signed.exists():
            return
        print(f"signing attempt {attempt} failed: {result.stderr.strip()}", file=sys.stderr)
        time.sleep(2 * attempt)
    sys.exit("could not sign the shortcut")


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        unsigned = Path(tmp) / "capture.wflow"
        signed = Path(tmp) / NAME
        with unsigned.open("wb") as f:
            plistlib.dump(workflow(team_id()), f, fmt=plistlib.FMT_BINARY)
        sign(unsigned, signed)
        for output in OUTPUTS:
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(signed, output)
            print(output.relative_to(ROOT))


if __name__ == "__main__":
    main()
