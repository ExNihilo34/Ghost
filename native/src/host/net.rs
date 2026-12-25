//! This computer on the network: its addresses, and waking other computers (Wake-on-LAN).
//!
//! A sleeping PC can't run Ghost, so something else that is awake on the same home network has to
//! send it a "magic packet". A PC running Ghost can do that for another computer, and Ghost tells
//! each viewer this PC's network card addresses, so they work with any wake-up app too.
use serde::{Deserialize, Serialize};
use std::net::{Ipv4Addr, UdpSocket};

/// One address of one network card, as the system reports it.
#[derive(Clone, Debug, PartialEq)]
pub struct Card { pub name: String, pub ip: Ipv4Addr, pub mask: Ipv4Addr, pub mac: Option<[u8; 6]> }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Address { pub kind: String, pub url: String }

pub fn is_tailscale(ip: Ipv4Addr, name: &str) -> bool {
    let [a, b, ..] = ip.octets();
    (a == 100 && (64..128).contains(&b)) || name.to_lowercase().contains("tailscale")
}
fn is_virtual(name: &str) -> bool {
    let n = name.to_lowercase();
    ["vethernet", "virtualbox", "vmware", "docker", "wsl", "hyper-v", "bridge", "vmnet", "utun", "virbr", "br-"].iter().any(|v| n.contains(v))
}
fn usable(c: &Card) -> bool { !c.ip.is_loopback() && !c.ip.is_link_local() && !c.ip.is_unspecified() }
fn at_home(c: &Card) -> bool { usable(c) && !is_tailscale(c.ip, &c.name) && !is_virtual(&c.name) }

/// Where other devices can reach this computer; Tailscale first, because it works from anywhere.
pub fn addresses(cards: &[Card], port: u16) -> Vec<Address> {
    let list = |tailscale: bool| cards.iter().filter(move |c| usable(c) && is_tailscale(c.ip, &c.name) == tailscale && (tailscale || !is_virtual(&c.name)))
        .map(move |c| Address { kind: if tailscale { "tailscale" } else { "home" }.into(), url: format!("http://{}:{port}", c.ip) });
    list(true).chain(list(false)).collect()
}
/// Every address a picture can be sent from (also virtual ones: somebody may use them).
pub fn stream_ips(cards: &[Card]) -> Vec<Ipv4Addr> {
    let mut out: Vec<Ipv4Addr> = vec![];
    for c in cards.iter().filter(|c| !c.ip.is_unspecified() && !c.ip.is_link_local()) { if !out.contains(&c.ip) { out.push(c.ip) } }
    if !out.contains(&Ipv4Addr::LOCALHOST) { out.push(Ipv4Addr::LOCALHOST) }
    out
}

// ---------- waking ----------
/// "AA-BB-CC-DD-EE-FF", "aabbccddeeff", … → its six numbers.
pub fn parse_mac(v: &str) -> Option<[u8; 6]> {
    let h: Vec<u8> = v.chars().filter_map(|c| c.to_digit(16)).map(|d| d as u8).collect();
    let m: [u8; 6] = h.chunks(2).map(|p| p[0] << 4 | p.get(1).copied().unwrap_or(0)).collect::<Vec<_>>().try_into().ok()?;
    (h.len() == 12 && m != [0; 6] && m != [255; 6]).then_some(m)
}
pub fn show_mac(m: &[u8; 6]) -> String { m.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":") }
pub fn local_macs(cards: &[Card]) -> Vec<String> {
    let mut out = vec![];
    for m in cards.iter().filter(|c| at_home(c)).filter_map(|c| c.mac).filter(|m| *m != [0; 6]) { let m = show_mac(&m); if !out.contains(&m) { out.push(m) } }
    out
}
/// The packet that wakes a computer: 6 × FF, then its address 16 times.
pub fn magic_packet(mac: [u8; 6]) -> Vec<u8> { [vec![0xff; 6], mac.repeat(16)].concat() }
/// Where to shout on each home network: 192.168.1.20 / 255.255.255.0 → 192.168.1.255.
pub fn broadcasts(cards: &[Card]) -> Vec<Ipv4Addr> {
    let mut out = vec![Ipv4Addr::BROADCAST];
    for c in cards.iter().filter(|c| at_home(c) && !c.mask.is_unspecified()) {
        let b = Ipv4Addr::from(u32::from(c.ip) | !u32::from(c.mask));
        if !out.contains(&b) { out.push(b) }
    }
    out
}
pub fn wake(mac: [u8; 6], cards: &[Card]) -> std::io::Result<usize> {
    let sock = UdpSocket::bind("0.0.0.0:0")?;
    sock.set_broadcast(true)?;
    let packet = magic_packet(mac);
    let mut sent = 0;
    for _ in 0..3 { for to in broadcasts(cards) { for port in [9, 7] { sent += usize::from(sock.send_to(&packet, (to, port)).is_ok()) } } }
    if sent > 0 { Ok(sent) } else { Err(std::io::Error::other("the network refused the wake-up packet")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn card(name: &str, ip: [u8; 4], mac: Option<[u8; 6]>) -> Card { Card { name: name.into(), ip: ip.into(), mask: [255, 255, 255, 0].into(), mac } }

    #[test]
    fn addresses_put_tailscale_first_and_skip_virtual_cards() {
        let m = Some([1, 2, 3, 4, 5, 6]);
        let cards = [card("lo", [127, 0, 0, 1], None), card("Ethernet", [192, 168, 1, 20], m), card("Wi-Fi", [192, 168, 1, 21], m), card("vEthernet (WSL)", [172, 20, 0, 1], m), card("Tailscale", [100, 101, 2, 3], None), card("Broken", [169, 254, 1, 1], m)];
        let urls: Vec<_> = addresses(&cards, 3000).into_iter().map(|a| (a.kind, a.url)).collect();
        assert_eq!(urls, [("tailscale".to_string(), "http://100.101.2.3:3000".to_string()), ("home".into(), "http://192.168.1.20:3000".into()), ("home".into(), "http://192.168.1.21:3000".into())]);
        assert_eq!(local_macs(&cards), ["01:02:03:04:05:06"]);
        assert_eq!(broadcasts(&cards), [Ipv4Addr::BROADCAST, Ipv4Addr::new(192, 168, 1, 255)]);
        assert!(!is_tailscale([100, 128, 0, 1].into(), "eth0") && is_tailscale([100, 64, 0, 1].into(), "eth0"));
    }
    #[test]
    fn network_card_addresses() {
        assert_eq!(parse_mac("AA-bb-CC-dd-EE-01"), Some([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 1]));
        for bad in ["", "aabbcc", "00:00:00:00:00:00", "ffffffffffff", "aabbccddeeff00"] { assert_eq!(parse_mac(bad), None, "{bad}") }
        let p = magic_packet([1; 6]);
        assert_eq!((p.len(), p[5], p[6]), (102, 255, 1));
    }
}
