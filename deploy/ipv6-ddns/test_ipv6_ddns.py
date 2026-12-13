import importlib.machinery
import importlib.util
import os
from pathlib import Path
import shlex
from types import SimpleNamespace
import unittest
from unittest.mock import patch

with patch.dict(os.environ, {"CLOUDFLARE_API_TOKEN": "test", "CLOUDFLARE_ZONE_ID": "test"}):
    loader = importlib.machinery.SourceFileLoader("ipv6_ddns", str(Path(__file__).with_name("vipertec-ipv6-ddns")))
    spec = importlib.util.spec_from_loader(loader.name, loader)
    ddns = importlib.util.module_from_spec(spec)
    loader.exec_module(ddns)


class Firewall:
    def __init__(self):
        self.rules = [["-s", "fd42:756e:6f61::/64", "!", "-o", "br-test", "-j", "MASQUERADE"]]
        self.commands = []

    def run(self, command):
        self.commands.append(command)
        assert command[:5] == ["ip6tables", "-w", "5", "-t", "nat"]
        operation = command[5]
        if operation == "-S":
            return SimpleNamespace(stdout="-P POSTROUTING ACCEPT\n" + "\n".join(
                shlex.join(["-A", "POSTROUTING"] + rule) for rule in self.rules))
        if operation == "-I":
            assert command[6:8] == ["POSTROUTING", "1"]
            self.rules.insert(0, command[8:])
        elif operation == "-D":
            self.rules.remove(command[7:])
        elif operation == "-C":
            assert command[7:] in self.rules
        else:
            raise AssertionError(command)
        return SimpleNamespace(stdout="")


class DockerEgressTests(unittest.TestCase):
    def setUp(self):
        self.firewall = Firewall()
        self.patches = [patch.object(ddns, "run", self.firewall.run),
                        patch.object(ddns, "DOCKER_EGRESS_SUBNET", "fd42:756e:6f61::/64"),
                        patch.object(ddns, "INTERFACE", "eth0"), patch.object(ddns, "log")]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def test_creates_scoped_rule_before_masquerade_without_changing_docker(self):
        original = self.firewall.rules[0][:]
        self.assertTrue(ddns.sync_docker_egress("2804:45bc:8000::50"))
        self.assertEqual(self.firewall.rules[-1], original)
        self.assertEqual(self.firewall.rules[0][:4], ["-s", "fd42:756e:6f61::/64", "-o", "eth0"])
        self.assertEqual(self.firewall.rules[0][-2:], ["--to-source", "2804:45bc:8000::50"])

    def test_repeated_cycle_does_not_duplicate_or_rewrite_rule(self):
        ddns.sync_docker_egress("2804:45bc:8000::50")
        self.firewall.commands.clear()
        self.assertFalse(ddns.sync_docker_egress("2804:45bc:8000::50"))
        self.assertEqual([c[5] for c in self.firewall.commands], ["-S"])

    def test_provider_or_prefix_change_replaces_only_exact_owned_rule(self):
        ddns.sync_docker_egress("2804:45bc:8000::50")
        self.assertTrue(ddns.sync_docker_egress("2803:9810:4c5e:9b00::50"))
        self.assertEqual(len(self.firewall.rules), 2)
        self.assertEqual(self.firewall.rules[0][-1], "2803:9810:4c5e:9b00::50")
        self.assertTrue(ddns.sync_docker_egress("2804:45bc:8001::50"))
        self.assertEqual(len(self.firewall.rules), 2)

    def test_repairs_priority_if_docker_inserted_masquerade_first(self):
        ddns.sync_docker_egress("2804:45bc:8000::50")
        self.firewall.rules.reverse()
        self.assertTrue(ddns.sync_docker_egress("2804:45bc:8000::50"))
        self.assertEqual(self.firewall.rules[0][-1], "2804:45bc:8000::50")
        self.assertEqual(len(self.firewall.rules), 2)

    def test_unconfigured_does_not_require_firewall_tools(self):
        with patch.object(ddns, "DOCKER_EGRESS_SUBNET", ""):
            self.assertFalse(ddns.sync_docker_egress("2804:45bc:8000::50"))
        self.assertEqual(self.firewall.commands, [])

    def test_invalid_networks_and_sources_fail_before_firewall_changes(self):
        for subnet in ("0.0.0.0/0", "::/0", "fc00::/7", "2001:db8::/64", "fd42:756e:6f61::4/64"):
            with self.subTest(subnet=subnet), patch.object(ddns, "DOCKER_EGRESS_SUBNET", subnet):
                with self.assertRaises((RuntimeError, ValueError)):
                    ddns.sync_docker_egress("2804:45bc:8000::50")
        for source in ("192.0.2.1", "::1", "fd42::1", "::"):
            with self.subTest(source=source), self.assertRaises(RuntimeError):
                ddns.sync_docker_egress(source)
        self.assertEqual(self.firewall.commands, [])

    def test_duplicate_owned_rules_fail_without_mutation(self):
        ddns.sync_docker_egress("2804:45bc:8000::50")
        self.firewall.rules.append(self.firewall.rules[0][:])
        self.firewall.commands.clear()
        with self.assertRaisesRegex(RuntimeError, "duplicada"):
            ddns.sync_docker_egress("2804:45bc:8001::50")
        self.assertEqual([c[5] for c in self.firewall.commands], ["-S"])

    def test_firewall_read_failure_does_not_attempt_mutation(self):
        with patch.object(ddns, "run", side_effect=PermissionError("denied")) as run:
            with self.assertRaises(PermissionError):
                ddns.sync_docker_egress("2804:45bc:8000::50")
            self.assertEqual(run.call_count, 1)

    def test_unrecognized_tagged_rule_is_preserved(self):
        self.firewall.rules.insert(0, ["-m", "comment", "--comment", ddns.DOCKER_EGRESS_COMMENT, "-j", "ACCEPT"])
        before = [rule[:] for rule in self.firewall.rules]
        with self.assertRaisesRegex(RuntimeError, "nao reconhecida"):
            ddns.sync_docker_egress("2804:45bc:8000::50")
        self.assertEqual(self.firewall.rules, before)
        self.assertEqual([c[5] for c in self.firewall.commands], ["-S"])


if __name__ == "__main__":
    unittest.main()
