import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

from mcp.shared.memory import create_connected_server_and_client_session
import router


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    async def test_mcp(self):
        with patch.object(router.client, "open", return_value=io.BytesIO(
                b'{"message":{"content":"OK"}}')) as send:
            async with create_connected_server_and_client_session(router.server) as session:
                result = await session.call_tool("ask_local", {"prompt": "Hi"})
                self.assertFalse(result.isError)
                self.assertEqual(result.content[0].text, "OK")
            req = send.call_args.args[0]
            self.assertEqual(req.full_url, "http://127.0.0.1:11434/api/chat")
            self.assertEqual(json.loads(req.data)["model"], "qwen2.5:1.5b")

    def test_reject(self):
        with patch.object(router.client, "open") as send:
            for args in [(" ",), ("x"*12001,), ("Hi", "cloud")]:
                with self.assertRaises(ValueError):
                    router.ask_local(*args)
            send.assert_not_called()

    def test_down(self):
        with patch.object(router.client, "open", side_effect=ConnectionRefusedError):
            with self.assertRaisesRegex(RuntimeError, "Ollama"):
                router.ask_local("Hi")

    def test_missing_model(self):
        with patch.object(router.client, "open",
                          side_effect=HTTPError(router.URL, 404, "", {}, None)):
            with self.assertRaisesRegex(RuntimeError, "ollama pull qwen2.5-coder:7b"):
                router.ask_local("Hi", "coding")
