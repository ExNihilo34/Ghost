//! Keeps people from guessing the PIN.
//!
//! After 5 wrong PINs a device is locked out for 15 minutes; after 25 wrong PINs from everyone
//! together, all PIN checks pause for 5 minutes. PINs are checked strictly one at a time and the
//! lock is looked at right before each check, so sending many guesses at once gets no more tries
//! than sending them one by one.
use crate::util::Locked;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MINUTE: Duration = Duration::from_secs(60);
const MAX_FAILS: u32 = 5;
const LOCKOUT: Duration = Duration::from_secs(15 * 60);
const FORGET: Duration = Duration::from_secs(60 * 60);
const GLOBAL_FAILS: usize = 25;
const GLOBAL_WINDOW: Duration = Duration::from_secs(15 * 60);
const GLOBAL_PAUSE: Duration = Duration::from_secs(5 * 60);
const WAITING_PER_DEVICE: usize = 3;
const WAITING: usize = 30;

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Alarm { Locked, Paused }
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Verdict { Right, Wrong { left: u32 }, Locked { minutes: u64 }, Busy }

#[derive(Default)]
struct Device { fails: u32, last: Option<Instant>, locked_until: Option<Instant> }
#[derive(Default)]
struct State {
    devices: HashMap<String, Device>,
    waiting: HashMap<String, usize>,
    fails: Vec<Instant>,
    paused_until: Option<Instant>,
}

pub struct Guard {
    state: Mutex<State>,
    line: tokio::sync::Mutex<()>,
    clock: Box<dyn Fn() -> Instant + Send + Sync>,
    alarm: Box<dyn Fn(Alarm, &str) + Send + Sync>,
}

fn minutes(until: Instant, now: Instant) -> u64 {
    until.saturating_duration_since(now).as_millis().div_ceil(MINUTE.as_millis()).max(1) as u64
}

/// Takes a device's place in the line back, also when it hangs up while waiting.
struct Place<'a>(&'a Guard, String);
impl Drop for Place<'_> {
    fn drop(&mut self) {
        let mut s = self.0.state.get();
        if let Some(n) = s.waiting.get_mut(&self.1) { *n -= 1; if *n == 0 { s.waiting.remove(&self.1); } }
    }
}

impl Guard {
    pub fn new(alarm: impl Fn(Alarm, &str) + Send + Sync + 'static) -> Self {
        Guard { state: Mutex::default(), line: Default::default(), clock: Box::new(Instant::now), alarm: Box::new(alarm) }
    }

    /// Is this device allowed to try now? None, or how many minutes it has to wait.
    pub fn locked_for(&self, address: &str) -> Option<u64> {
        let (now, s) = ((self.clock)(), self.state.get());
        s.paused_until.filter(|t| now < *t).or_else(|| s.devices.get(address)?.locked_until.filter(|t| now < *t)).map(|t| minutes(t, now))
    }

    fn wrong(&self, address: &str) -> u32 {
        let now = (self.clock)();
        let mut alarms = vec![];
        let left = {
            let mut s = self.state.get();
            s.devices.retain(|_, d| d.locked_until.is_some_and(|t| now < t) || d.last.is_some_and(|t| now.duration_since(t) <= FORGET));
            let d = s.devices.entry(address.into()).or_default();
            d.fails += 1;
            d.last = Some(now);
            let left = MAX_FAILS.saturating_sub(d.fails);
            if left == 0 { d.fails = 0; d.locked_until = Some(now + LOCKOUT); alarms.push(Alarm::Locked); }
            s.fails.retain(|t| now.duration_since(*t) < GLOBAL_WINDOW);
            s.fails.push(now);
            if s.fails.len() >= GLOBAL_FAILS { s.fails.clear(); s.paused_until = Some(now + GLOBAL_PAUSE); alarms.push(Alarm::Paused); }
            left
        };
        for a in alarms { (self.alarm)(a, address) }
        left
    }

    /// `verify` is slow on purpose (it hashes the PIN), so it runs on a thread of its own.
    pub async fn attempt(self: &Arc<Self>, address: &str, verify: impl FnOnce() -> bool + Send + 'static) -> Verdict {
        {
            let mut s = self.state.get();
            let mine = s.waiting.get(address).copied().unwrap_or(0);
            if mine >= WAITING_PER_DEVICE || s.waiting.values().sum::<usize>() >= WAITING { return Verdict::Busy }
            s.waiting.insert(address.into(), mine + 1);
        }
        let _place = Place(self, address.into());
        let me = self.clone();
        let who = address.to_string();
        // On its own task: a device that hangs up during the check can't dodge being counted.
        let check = tokio::spawn(async move {
            let _turn = me.line.lock().await;
            if let Some(minutes) = me.locked_for(&who) { return Verdict::Locked { minutes } }
            if tokio::task::spawn_blocking(verify).await.unwrap_or(false) { me.state.get().devices.remove(&who); return Verdict::Right }
            match me.wrong(&who) { 0 => Verdict::Locked { minutes: LOCKOUT.as_secs() / 60 }, left => Verdict::Wrong { left } }
        });
        check.await.unwrap_or(Verdict::Busy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};

    fn make() -> (Arc<Guard>, Arc<AtomicU64>, Arc<Mutex<Vec<Alarm>>>) {
        let (skip, alarms) = (Arc::new(AtomicU64::new(0)), Arc::new(Mutex::new(vec![])));
        let (s, a, start) = (skip.clone(), alarms.clone(), Instant::now());
        let mut g = Guard::new(move |x, _| a.get().push(x));
        g.clock = Box::new(move || start + Duration::from_secs(s.load(SeqCst)));
        (Arc::new(g), skip, alarms)
    }

    #[tokio::test]
    async fn five_tries_then_fifteen_minutes() {
        let (g, skip, alarms) = make();
        for left in (1..5).rev() { assert_eq!(g.attempt("a", || false).await, Verdict::Wrong { left }) }
        assert_eq!(g.attempt("a", || false).await, Verdict::Locked { minutes: 15 });
        assert_eq!(g.attempt("a", || true).await, Verdict::Locked { minutes: 15 }, "even the right PIN has to wait");
        assert_eq!(g.attempt("b", || true).await, Verdict::Right, "others are not affected");
        assert_eq!(*alarms.get(), [Alarm::Locked]);
        skip.store(15 * 60 + 1, SeqCst);
        assert_eq!(g.attempt("a", || true).await, Verdict::Right);
        assert_eq!(g.attempt("a", || false).await, Verdict::Wrong { left: 4 }, "a right PIN clears old mistakes");
    }

    #[tokio::test]
    async fn guessing_from_many_devices_pauses_everyone() {
        let (g, skip, alarms) = make();
        for i in 0..25 { g.attempt(&format!("d{i}"), || false).await; }
        assert_eq!(g.attempt("new", || true).await, Verdict::Locked { minutes: 5 });
        assert_eq!(*alarms.get(), [Alarm::Paused]);
        skip.store(301, SeqCst);
        assert_eq!(g.attempt("new", || true).await, Verdict::Right);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn many_guesses_at_once_get_no_extra_tries() {
        let (g, _, _) = make();
        let tried = Arc::new(AtomicUsize::new(0));
        let all = (0..40).map(|_| { let (g, t) = (g.clone(), tried.clone()); tokio::spawn(async move { g.attempt("a", move || { t.fetch_add(1, SeqCst); std::thread::sleep(Duration::from_millis(5)); false }).await }) });
        let got = futures_util::future::join_all(all.collect::<Vec<_>>()).await;
        assert!(tried.load(SeqCst) <= 5);
        assert!(got.iter().filter(|r| matches!(r, Ok(Verdict::Busy))).count() >= 30);
        assert_eq!(g.state.get().waiting.len(), 0);
    }
}
