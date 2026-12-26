"""#372: declaring approval by voice and text, and how often the full note is sent."""

import unittest

from controller.delivery import deliver, framed, note_tag, parse_route
from controller.mcp_server import CHANNEL_INSTRUCTIONS, channel_notification
from controller.sisters import SisterRegistry

A = "a" * 16
PASEO_ID = "ae9348bb-ab04-47c4-99c4-5c4ccd3915ed"


def info(session, paseo=None, channel=False):
    return {"session": session, "source": "Claude Code", "ticket": "353",
            "label": "Yidhari Claude Code · feat/353-x", "paseo": paseo, "channel": channel}


class NoteTextTests(unittest.TestCase):
    def test_without_approval_the_note_is_unchanged(self):
        for via in ("voice", "typed"):
            self.assertEqual(framed("hi", via), framed("hi", via, approval=False))
            self.assertIn("not an approval", framed("hi", via).partition("\n\n")[0])

    def test_a_typed_approval_may_approve_what_you_proposed(self):
        note = framed("yes, open the PR", "typed", approval=True).partition("\n\n")[0]
        for words in ("approval by voice and text", "may approve", "typed"):
            self.assertIn(words, note)
        self.assertNotIn("not an approval", note)

    def test_a_spoken_approval_needs_a_read_back_and_a_clear_yes(self):
        note = framed("yes", "voice", approval=True).partition("\n\n")[0]
        for words in ("read the exact action back aloud", "clear yes", "ask again", "misheard",
                      "permission prompt"):
            self.assertIn(words, note)

    def test_the_short_tag_names_where_it_came_from_and_the_approval_state(self):
        self.assertEqual(note_tag("voice", True), "[Yidhari avatar · voice · approvals on]")
        self.assertEqual(note_tag("typed", False), "[Yidhari avatar · typed · approvals off]")

    def test_notes_and_tags_stay_short(self):
        for via in ("voice", "typed"):
            for approval in (False, True):
                self.assertLessEqual(len(framed("", via, approval=approval)), 420)
                self.assertLessEqual(len(note_tag(via, approval)), 45)


class OnceThenTagTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.registry = SisterRegistry(clock=lambda: 1.0)
        self.sent = []
        self.handle = self.registry.register(info(A, paseo=PASEO_ID), lambda m: None)

    async def send_paseo(self, agent_id, prompt):
        self.sent.append(prompt)

    async def say(self, text, via="voice", approval=False, note="once"):
        return await deliver(self.registry, A, text, via, send_paseo=self.send_paseo,
                             approval=approval, note=note)

    async def test_the_full_note_goes_once_then_a_tag(self):
        await self.say("one")
        await self.say("two")
        self.assertEqual(self.sent[0], framed("one", "voice"))
        self.assertEqual(self.sent[1], f"{note_tag('voice', False)}\n\ntwo")

    async def test_a_change_of_via_or_approval_sends_the_full_note_again(self):
        await self.say("one")
        await self.say("two", via="typed")
        await self.say("three", approval=True)
        await self.say("four", approval=True)
        self.assertEqual(self.sent[1], framed("two", "typed"))
        self.assertEqual(self.sent[2], framed("three", "voice", approval=True))
        self.assertEqual(self.sent[3], f"{note_tag('voice', True)}\n\nfour")

    async def test_every_message_always_carries_the_full_note(self):
        await self.say("one", note="every")
        await self.say("two", note="every")
        self.assertEqual(self.sent, [framed("one", "voice"), framed("two", "voice")])

    async def test_a_sister_who_registers_again_gets_the_full_note_again(self):
        await self.say("one")
        self.registry.unregister(self.handle)
        self.registry.register(info(A, paseo=PASEO_ID), lambda m: None)
        await self.say("two")
        self.assertEqual(self.sent[1], framed("two", "voice"))

    async def test_a_failed_send_does_not_count_as_noted(self):
        from controller.delivery import PaseoError

        async def failing(agent_id, prompt):
            raise PaseoError("agent not found")

        await deliver(self.registry, A, "lost", "voice", send_paseo=failing)
        await self.say("again")
        self.assertEqual(self.sent, [framed("again", "voice")])


class ChannelApprovalTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_channel_event_carries_the_approval_state(self):
        registry = SisterRegistry()
        pushed = []
        registry.register(info(A, channel=True), pushed.append)
        await deliver(registry, A, "yes", "voice", approval=True)
        self.assertIs(pushed[0]["approval"], True)
        note = channel_notification(pushed[0])
        self.assertEqual(note.params["meta"]["approval"], "on")
        self.assertEqual(note.params["content"], "yes")

    async def test_the_bridge_forwards_every_to_a_channel_listener(self):
        registry = SisterRegistry()
        pushed = []
        registry.register(info(A, channel=True), pushed.append)
        await deliver(registry, A, "hello", "voice", note="every")
        self.assertEqual(pushed[0].get("note"), "every")
        self.assertEqual(channel_notification(pushed[0]).params["content"], "hello")

    def test_the_channel_instructions_explain_approval(self):
        for words in ('approval="on"', "read the exact action back aloud", "clear yes",
                      'approval="off"'):
            self.assertIn(words, CHANNEL_INSTRUCTIONS)


class RouteFrameFieldsTests(unittest.TestCase):
    def test_approval_and_note_have_safe_defaults_and_are_checked(self):
        route = parse_route({"type": "route", "text": "hi", "via": "typed"})
        self.assertEqual((route["approval"], route["note"]), (False, "once"))
        route = parse_route({"type": "route", "text": "hi", "via": "typed", "approval": True, "note": "every"})
        self.assertEqual((route["approval"], route["note"]), (True, "every"))
        for bad in ({"approval": "yes"}, {"approval": 1}, {"note": "never"}, {"note": None}):
            with self.assertRaises(ValueError, msg=bad):
                parse_route({"type": "route", "text": "hi", "via": "typed", **bad})


if __name__ == "__main__":
    unittest.main()
