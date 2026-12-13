import { expect, it } from "vitest";
import {
  chatSocketUrl,
  normalizeChatAddress,
} from "../../android-chat/web/src/server-address.js";

it.each([
  ["192.168.1.20", "http://192.168.1.20:9335/chat"],
  ["192.168.1.20/chat", "http://192.168.1.20:9335/chat"],
  ["192.168.1.20:1234", "http://192.168.1.20:1234/chat"],
  ["http://192.168.1.20", "http://192.168.1.20/chat"],
  ["https://chat.example.com", "https://chat.example.com/chat"],
  ["https://chat.example.com:8443/chat/", "https://chat.example.com:8443/chat"],
])("shows the completed address for %s", (input, expected) => {
  expect(normalizeChatAddress(input)).toBe(expected);
});

it.each([
  "",
  "http://user:pass@192.168.1.20",
  "ftp://192.168.1.20",
  "http://192.168.1.20/api",
  "http://192.168.1.20:abc/chat",
  "192.168.1.20\\chat",
])("rejects unusable address %s before verification", (input) => {
  expect(() => normalizeChatAddress(input)).toThrow();
});

it("maps the verified address to the same-origin Chat WebSocket with only the client id", () => {
  expect(chatSocketUrl(normalizeChatAddress("192.168.1.20"), "client-id")).toBe(
    "ws://192.168.1.20:9335/ws/chat?clientId=client-id",
  );
  expect(chatSocketUrl(normalizeChatAddress("https://chat.example.com"), "client-2")).toBe(
    "wss://chat.example.com/ws/chat?clientId=client-2",
  );
});
