import { expect, it } from "vitest";
import {
  chatSocketUrl,
  LocalAddressError,
  normalizeChatAddress,
} from "../../../android-chat/web/src/server-address.js";

it.each([
  ["192.168.1.20", "http://192.168.1.20:9335/"],
  ["192.168.1.20:1234", "http://192.168.1.20:1234/"],
  ["192.168.1.20:80", "http://192.168.1.20/"],
  ["http://192.168.1.20", "http://192.168.1.20/"],
  ["https://chat.example.com", "https://chat.example.com/"],
  ["https://chat.example.com:8443/", "https://chat.example.com:8443/"],
  ["[2001:db8::20]", "http://[2001:db8::20]:9335/"],
  ["[2001:db8::20]:8450", "http://[2001:db8::20]:8450/"],
])("shows the completed address for %s", (input, expected) => {
  expect(normalizeChatAddress(input)).toBe(expected);
});

it.each([
  "",
  "http://user:pass@192.168.1.20",
  "ftp://192.168.1.20",
  "http://192.168.1.20/api",
  "http://192.168.1.20:abc/",
  "192.168.1.20/chat",
  "https://chat.example.com:8443/chat/",
  "https://chat.example.com/chat/..",
  "chat.example.com:8443",
  "192.168.1.20\\chat",
])("rejects unusable address %s before verification", (input) => {
  expect(() => normalizeChatAddress(input)).toThrow();
});

it.each([
  "http://LOCALHOST.:9335/",
  "dev.localhost",
  "127.1",
  "127.255.0.1:9335",
  "0.0.0.0",
  "[::]",
  "[::1]",
  "[::ffff:127.0.0.1]",
])("distinguishes a local target from a malformed address: %s", (input) => {
  expect(() => normalizeChatAddress(input)).toThrow(LocalAddressError);
});

it("maps the verified address to the same-origin Chat WebSocket with only the client id", () => {
  expect(chatSocketUrl(normalizeChatAddress("192.168.1.20"), "client-id")).toBe(
    "ws://192.168.1.20:9335/ws/chat?clientId=client-id",
  );
  expect(chatSocketUrl(normalizeChatAddress("https://chat.example.com"), "client-2")).toBe(
    "wss://chat.example.com/ws/chat?clientId=client-2",
  );
});
