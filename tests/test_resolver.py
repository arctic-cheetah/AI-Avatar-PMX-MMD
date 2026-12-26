"""#353 R2: the resolver picks exactly one sister for each message, or says why not."""

import unittest

from controller.sisters import resolve

A, B, C = "a" * 16, "b" * 16, "c" * 16


def sister(session, ticket=None, last_spoke=None):
    return {"session": session, "source": "Claude Code", "ticket": ticket,
            "label": f"Yidhari Claude Code · {ticket or 'session ' + session[:6]}",
            "paseo": None, "channel": False, "last_spoke": last_spoke, "since": 0.0}


def sessions(answer):
    return [s["session"] for s in answer["sisters"]]


class AddressTests(unittest.TestCase):
    def test_an_address_picks_the_sister_on_that_ticket(self):
        answer = resolve("353", [sister(A, "352"), sister(B, "353")])
        self.assertEqual((answer["route"], answer["session"]), ("sister", B))
        self.assertEqual(answer["label"], "Yidhari Claude Code · 353")

    def test_an_address_wins_over_an_open_ask_and_the_last_speaker(self):
        answer = resolve("353", [sister(A, "352", last_spoke=9.0), sister(B, "353")],
                         pinned=A, asking=True)
        self.assertEqual((answer["route"], answer["session"]), ("sister", B))

    def test_a_number_fits_a_keyed_ticket_too_so_both_are_offered(self):
        answer = resolve("57", [sister(A, "57"), sister(B, "OPS-57"), sister(C, "OPS-570")])
        self.assertEqual(answer["route"], "choose")
        self.assertEqual(sessions(answer), [A, B])

    def test_a_keyed_address_fits_only_that_tracker(self):
        answer = resolve("ops-57", [sister(A, "57"), sister(B, "OPS-57"), sister(C, "WEB-57")])
        self.assertEqual((answer["route"], answer["session"]), ("sister", B))

    def test_nobody_on_that_ticket_is_never_sent_elsewhere(self):
        answer = resolve("99", [sister(A, "352", last_spoke=5.0)], pinned=A)
        self.assertEqual((answer["route"], answer["reason"]), ("none", "no-match"))
        self.assertNotIn("session", answer)


class UnaddressedTests(unittest.TestCase):
    def test_an_open_ask_takes_a_message_that_names_nobody(self):
        answer = resolve(None, [sister(A, last_spoke=5.0)], asking=True)
        self.assertEqual(answer, {"route": "ask"})

    def test_an_open_ask_works_even_with_no_sister_listening(self):
        self.assertEqual(resolve(None, [], asking=True), {"route": "ask"})

    def test_the_pinned_sister_takes_it(self):
        answer = resolve(None, [sister(A, last_spoke=9.0), sister(B)], pinned=B)
        self.assertEqual((answer["route"], answer["session"]), ("sister", B))

    def test_a_pinned_sister_who_has_gone_does_not_fall_through(self):
        answer = resolve(None, [sister(A, last_spoke=9.0)], pinned=B)
        self.assertEqual((answer["route"], answer["reason"]), ("none", "gone"))

    def test_the_sister_who_spoke_last_takes_it(self):
        answer = resolve(None, [sister(A, last_spoke=5.0), sister(B, last_spoke=7.0), sister(C)])
        self.assertEqual((answer["route"], answer["session"]), ("sister", B))

    def test_the_only_sister_listening_takes_it(self):
        answer = resolve(None, [sister(A)])
        self.assertEqual((answer["route"], answer["session"]), ("sister", A))

    def test_several_sisters_and_nobody_has_spoken_means_choose(self):
        answer = resolve(None, [sister(A, "352"), sister(B, "353")])
        self.assertEqual(answer["route"], "choose")
        self.assertEqual(sessions(answer), [A, B])

    def test_no_sister_listening(self):
        self.assertEqual(resolve(None, []), {"route": "none", "reason": "no-sisters"})

    def test_an_empty_address_counts_as_none(self):
        answer = resolve("", [sister(A)])
        self.assertEqual((answer["route"], answer["session"]), ("sister", A))


class AnswerShapeTests(unittest.TestCase):
    def test_choices_carry_only_what_the_page_shows(self):
        answer = resolve(None, [sister(A, "352"), sister(B, "353")])
        self.assertEqual(answer["sisters"][0], {"session": A, "label": "Yidhari Claude Code · 352",
                                                "ticket": "352"})

    def test_the_input_list_is_not_changed(self):
        sisters = [sister(A, "352"), sister(B, "353")]
        before = [dict(s) for s in sisters]
        resolve("353", sisters, pinned=A)
        self.assertEqual(sisters, before)


if __name__ == "__main__":
    unittest.main()
