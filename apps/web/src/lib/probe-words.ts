// The plain names of the probe and hook clients ("Palworld REST API", not
// the client id "palworldRest"), for the Hooks page, the History page and
// the status chip (Gate 2 N3: the chip said "The palworldRest probe did
// not answer").

/** The plain words of a client kind, for badges and sentences. */
export function sourceWord(source: string): string {
  switch (source) {
    case "palworldRest":
      return "Palworld REST API";
    case "sourceRcon":
      return "RCON";
    case "rustWebRcon":
      return "WebRCON";
    case "telnet7dtd":
      return "telnet";
    case "a2s":
      return "A2S query";
    case "sshCommand":
      return "SSH command";
    case "dockerProxy":
      return "docker proxy";
    default:
      return source;
  }
}
