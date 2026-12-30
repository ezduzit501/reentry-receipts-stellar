//! # Reentry Attest
//!
//! A multi-issuer attestation registry for reentry milestones on Stellar.
//!
//! People on supervision, or coming home, have to prove check-ins, classes,
//! treatment sessions, work search and employment to several offices. Today
//! each proof request means handing over the whole document. This contract
//! lets the office that produced the document (the *issuer*) anchor only its
//! SHA-256 hash, tied to a pseudonymous Stellar address the person controls
//! (the *subject*). The document itself never goes on chain.
//!
//! * The admin registers issuers (a program, an employer, a class provider,
//!   a supervision office) with a display name and the categories each one
//!   may attest. The admin can suspend and reinstate an issuer.
//! * `attest` needs BOTH the issuer and the subject to sign. Nobody gets an
//!   attestation written about them without consenting.
//! * The issuer can revoke its own attestation with a reason hash. The
//!   subject can hide an attestation from their public list, but cannot
//!   delete or change the issuer's record.
//! * A verifier recomputes the SHA-256 of the document the subject chooses
//!   to reveal and calls `verify(id, hash)`, which returns `Valid`,
//!   `Mismatch`, `Revoked`, `Expired` or `IssuerSuspended`.
//! * `packet` pages through a subject's visible attestations (optionally one
//!   category). `summary` counts valid attestations per category and the
//!   current unbroken streak, for "12 check-ins in a row" style proof.
//!
//! Records live in persistent storage. The admin and counters live in
//! instance storage. TTLs are extended on every touch.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env, Map,
    String, Vec,
};

/// Persistent entries are bumped to this many ledgers when they drop below
/// [`TTL_THRESHOLD`].
const TTL_EXTEND_TO: u32 = 500_000;
const TTL_THRESHOLD: u32 = 100_000;
/// Largest page `packet` and `issuers` return.
pub const MAX_PAGE: u32 = 20;
/// Most list entries `packet` looks at in one call (bounds read cost when a
/// category filter skips many entries).
pub const MAX_SCAN: u32 = 50;
/// `summary` looks at this many of the subject's most recent attestations.
pub const SUMMARY_SCAN: u32 = 60;
/// Cap on attestations per subject, so the subject index stays small.
pub const MAX_PER_SUBJECT: u32 = 500;
/// Longest issuer display name, in bytes.
pub const MAX_NAME_LEN: u32 = 64;
/// Number of [`Category`] variants.
pub const CATEGORY_COUNT: u32 = 6;

// ---------------------------------------------------------------- types

/// What a milestone is about. Encoded on chain as a `u32`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Category {
    CheckIn = 0,
    Class = 1,
    Treatment = 2,
    WorkSearch = 3,
    Employment = 4,
    Housing = 5,
}

impl Category {
    const ALL: [Category; 6] = [
        Category::CheckIn,
        Category::Class,
        Category::Treatment,
        Category::WorkSearch,
        Category::Employment,
        Category::Housing,
    ];

    fn index(self) -> usize {
        self as usize
    }
}

/// What kind of office an issuer is. Display only; it grants nothing.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum IssuerKind {
    Program = 0,
    Employer = 1,
    ClassProvider = 2,
    SupervisionOffice = 3,
    TreatmentProvider = 4,
    HousingProvider = 5,
}

/// Result of checking an attestation. Encoded on chain as a `u32`.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    /// Hash matches, not revoked, not expired, issuer in good standing.
    Valid = 0,
    /// The document shown is not the one that was attested.
    Mismatch = 1,
    /// The issuer revoked this attestation.
    Revoked = 2,
    /// `valid_until` has passed.
    Expired = 3,
    /// The admin has suspended the issuer.
    IssuerSuspended = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Issuer {
    pub address: Address,
    pub name: String,
    pub kind: IssuerKind,
    /// Categories this issuer may attest. Never empty, no duplicates.
    pub categories: Vec<Category>,
    pub active: bool,
    pub registered_at: u64,
    /// 0 while active.
    pub suspended_at: u64,
    /// SHA-256 of the admin's written reason. All zero while active.
    pub suspend_reason: BytesN<32>,
    /// Attestations this issuer has written.
    pub attestations: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    pub id: u64,
    pub issuer: Address,
    pub subject: Address,
    pub category: Category,
    /// SHA-256 of the document. The document stays with the subject.
    pub doc_hash: BytesN<32>,
    pub issued_at: u64,
    /// Ledger timestamp (seconds) after which it reads `Expired`.
    pub valid_until: Option<u64>,
    pub revoked: bool,
    /// 0 unless revoked.
    pub revoked_at: u64,
    /// SHA-256 of the issuer's written reason. All zero unless revoked.
    pub revoke_reason: BytesN<32>,
    /// Hidden by the subject from their public list. The record stays.
    pub hidden: bool,
}

/// An attestation plus what a reader needs to show it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttestationView {
    pub attestation: Attestation,
    /// Status against its own stored hash (never `Mismatch`).
    pub status: Status,
    pub issuer_name: String,
    pub issuer_kind: IssuerKind,
}

/// One page of a subject's packet.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Page {
    pub items: Vec<AttestationView>,
    /// Pass as `start` to get the next page.
    pub next: u32,
    /// True when the subject's list has been read to the end.
    pub done: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CategoryCount {
    pub category: Category,
    /// Visible attestations in this category that read `Valid`.
    pub valid: u32,
    /// Valid ones in a row, counting back from the most recent, stopping at
    /// the first one that is revoked, expired or from a suspended issuer.
    pub streak: u32,
    /// `issued_at` of the most recent valid one, 0 if none.
    pub latest: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Summary {
    pub subject: Address,
    /// Attestations ever written for this subject, hidden ones included.
    pub total: u32,
    /// How many of the most recent ones were counted.
    pub scanned: u32,
    /// True when `total > scanned`.
    pub truncated: bool,
    pub hidden: u32,
    pub valid: u32,
    pub revoked: u32,
    pub expired: u32,
    pub suspended: u32,
    /// One row per category, in [`Category`] order.
    pub categories: Vec<CategoryCount>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    IssuerExists = 1,
    IssuerNotFound = 2,
    IssuerSuspended = 3,
    IssuerActive = 4,
    CategoryNotAllowed = 5,
    InvalidName = 6,
    InvalidCategories = 7,
    InvalidHash = 8,
    InvalidExpiry = 9,
    SelfAttestation = 10,
    DuplicateDocument = 11,
    NotFound = 12,
    AlreadyRevoked = 13,
    VisibilityUnchanged = 14,
    SubjectLimitReached = 15,
    Overflow = 16,
    SameAdmin = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: admin address.
    Admin,
    /// Instance: attestations written (also the last id).
    AttCount,
    /// Instance: issuers registered.
    IssuerCount,
    /// Persistent: issuer record by address.
    Issuer(Address),
    /// Persistent: issuer address by registration index (0-based).
    IssuerAt(u32),
    /// Persistent: attestation by id (1-based).
    Att(u64),
    /// Persistent: a subject's attestation ids, oldest first.
    Subject(Address),
    /// Persistent: attestation id by document hash.
    Doc(BytesN<32>),
}

// ---------------------------------------------------------------- events

#[contractevent(topics = ["admin_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChangedEvent {
    pub old: Address,
    pub new: Address,
}

#[contractevent(topics = ["issuer_registered"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssuerRegisteredEvent {
    #[topic]
    pub issuer: Address,
    pub name: String,
    pub kind: IssuerKind,
    pub categories: Vec<Category>,
}

#[contractevent(topics = ["issuer_updated"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssuerUpdatedEvent {
    #[topic]
    pub issuer: Address,
    pub name: String,
    pub kind: IssuerKind,
    pub categories: Vec<Category>,
}

#[contractevent(topics = ["issuer_suspended"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssuerSuspendedEvent {
    #[topic]
    pub issuer: Address,
    pub reason_hash: BytesN<32>,
    pub at: u64,
}

#[contractevent(topics = ["issuer_reinstated"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IssuerReinstatedEvent {
    #[topic]
    pub issuer: Address,
    pub at: u64,
}

#[contractevent(topics = ["attested"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttestedEvent {
    #[topic]
    pub id: u64,
    #[topic]
    pub subject: Address,
    pub issuer: Address,
    pub category: Category,
    pub doc_hash: BytesN<32>,
    pub valid_until: Option<u64>,
}

#[contractevent(topics = ["revoked"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RevokedEvent {
    #[topic]
    pub id: u64,
    pub issuer: Address,
    pub reason_hash: BytesN<32>,
    pub at: u64,
}

#[contractevent(topics = ["visibility"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VisibilityEvent {
    #[topic]
    pub id: u64,
    pub subject: Address,
    pub hidden: bool,
}

// ---------------------------------------------------------------- storage helpers

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn get_persistent<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
) -> Option<V> {
    let value = env.storage().persistent().get::<_, V>(key);
    if value.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    value
}

fn set_persistent<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &DataKey,
    value: &V,
) {
    env.storage().persistent().set(key, value);
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn read_admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

fn load_issuer(env: &Env, issuer: &Address) -> Result<Issuer, Error> {
    get_persistent(env, &DataKey::Issuer(issuer.clone())).ok_or(Error::IssuerNotFound)
}

fn save_issuer(env: &Env, issuer: &Issuer) {
    set_persistent(env, &DataKey::Issuer(issuer.address.clone()), issuer);
}

fn load_att(env: &Env, id: u64) -> Result<Attestation, Error> {
    get_persistent(env, &DataKey::Att(id)).ok_or(Error::NotFound)
}

fn save_att(env: &Env, att: &Attestation) {
    set_persistent(env, &DataKey::Att(att.id), att);
}

fn subject_ids(env: &Env, subject: &Address) -> Vec<u64> {
    get_persistent(env, &DataKey::Subject(subject.clone())).unwrap_or_else(|| Vec::new(env))
}

fn zero_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0u8; 32])
}

fn is_zero(hash: &BytesN<32>) -> bool {
    hash.to_array() == [0u8; 32]
}

fn validate_name(name: &String) -> Result<(), Error> {
    let len = name.len();
    if len == 0 || len > MAX_NAME_LEN {
        return Err(Error::InvalidName);
    }
    Ok(())
}

fn validate_categories(categories: &Vec<Category>) -> Result<(), Error> {
    let len = categories.len();
    if len == 0 || len > CATEGORY_COUNT {
        return Err(Error::InvalidCategories);
    }
    let mut seen = [false; 6];
    for c in categories.iter() {
        let i = c.index();
        if seen[i] {
            return Err(Error::InvalidCategories);
        }
        seen[i] = true;
    }
    Ok(())
}

/// Status of an attestation against its own hash, given the issuer's
/// current standing. Order: revoked, expired, issuer suspended, valid.
fn status_of(env: &Env, att: &Attestation, issuer_active: bool) -> Status {
    if att.revoked {
        return Status::Revoked;
    }
    if let Some(until) = att.valid_until {
        if env.ledger().timestamp() >= until {
            return Status::Expired;
        }
    }
    if !issuer_active {
        return Status::IssuerSuspended;
    }
    Status::Valid
}

/// Loads issuers once per call while iterating a subject's list.
struct IssuerCache {
    map: Map<Address, Issuer>,
}

impl IssuerCache {
    fn new(env: &Env) -> Self {
        Self { map: Map::new(env) }
    }

    fn get(&mut self, env: &Env, addr: &Address) -> Issuer {
        if let Some(i) = self.map.get(addr.clone()) {
            return i;
        }
        // An attestation can only exist for a registered issuer, and issuers
        // are never deleted, so this lookup always succeeds.
        let issuer = load_issuer(env, addr).unwrap();
        self.map.set(addr.clone(), issuer.clone());
        issuer
    }
}

fn view_of(env: &Env, att: Attestation, issuer: &Issuer) -> AttestationView {
    let status = status_of(env, &att, issuer.active);
    AttestationView {
        attestation: att,
        status,
        issuer_name: issuer.name.clone(),
        issuer_kind: issuer.kind,
    }
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct ReentryAttest;

#[contractimpl]
impl ReentryAttest {
    /// Sets the admin who registers and suspends issuers.
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::AttCount, &0u64);
        env.storage().instance().set(&DataKey::IssuerCount, &0u32);
        bump_instance(&env);
    }

    // ------------------------------------------------------------ admin

    pub fn admin(env: Env) -> Address {
        read_admin(&env)
    }

    /// Hands the admin role to `new_admin`. Both the current and the new
    /// admin sign, so the role cannot be sent to a mistyped address.
    pub fn set_admin(env: Env, new_admin: Address) -> Result<(), Error> {
        let old = read_admin(&env);
        if old == new_admin {
            return Err(Error::SameAdmin);
        }
        old.require_auth();
        new_admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        bump_instance(&env);
        AdminChangedEvent {
            old,
            new: new_admin,
        }
        .publish(&env);
        Ok(())
    }

    /// Registers an issuer and the categories it may attest.
    pub fn register_issuer(
        env: Env,
        issuer: Address,
        name: String,
        kind: IssuerKind,
        categories: Vec<Category>,
    ) -> Result<(), Error> {
        read_admin(&env).require_auth();
        validate_name(&name)?;
        validate_categories(&categories)?;
        if env
            .storage()
            .persistent()
            .has(&DataKey::Issuer(issuer.clone()))
        {
            return Err(Error::IssuerExists);
        }
        let index: u32 = env
            .storage()
            .instance()
            .get(&DataKey::IssuerCount)
            .unwrap_or(0);
        let next = index.checked_add(1).ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::IssuerCount, &next);
        bump_instance(&env);
        set_persistent(&env, &DataKey::IssuerAt(index), &issuer);

        let record = Issuer {
            address: issuer.clone(),
            name: name.clone(),
            kind,
            categories: categories.clone(),
            active: true,
            registered_at: env.ledger().timestamp(),
            suspended_at: 0,
            suspend_reason: zero_hash(&env),
            attestations: 0,
        };
        save_issuer(&env, &record);

        IssuerRegisteredEvent {
            issuer,
            name,
            kind,
            categories,
        }
        .publish(&env);
        Ok(())
    }

    /// Changes an issuer's name, kind or allowed categories. Existing
    /// attestations are not touched.
    pub fn update_issuer(
        env: Env,
        issuer: Address,
        name: String,
        kind: IssuerKind,
        categories: Vec<Category>,
    ) -> Result<(), Error> {
        read_admin(&env).require_auth();
        validate_name(&name)?;
        validate_categories(&categories)?;
        let mut record = load_issuer(&env, &issuer)?;
        record.name = name.clone();
        record.kind = kind;
        record.categories = categories.clone();
        save_issuer(&env, &record);
        bump_instance(&env);
        IssuerUpdatedEvent {
            issuer,
            name,
            kind,
            categories,
        }
        .publish(&env);
        Ok(())
    }

    /// Suspends an issuer. It can no longer attest, and every attestation it
    /// wrote reads `IssuerSuspended` until it is reinstated. `reason_hash`
    /// is the SHA-256 of the admin's written reason.
    pub fn suspend_issuer(env: Env, issuer: Address, reason_hash: BytesN<32>) -> Result<(), Error> {
        read_admin(&env).require_auth();
        let mut record = load_issuer(&env, &issuer)?;
        if !record.active {
            return Err(Error::IssuerSuspended);
        }
        let now = env.ledger().timestamp();
        record.active = false;
        record.suspended_at = now;
        record.suspend_reason = reason_hash.clone();
        save_issuer(&env, &record);
        bump_instance(&env);
        IssuerSuspendedEvent {
            issuer,
            reason_hash,
            at: now,
        }
        .publish(&env);
        Ok(())
    }

    /// Lifts a suspension.
    pub fn reinstate_issuer(env: Env, issuer: Address) -> Result<(), Error> {
        read_admin(&env).require_auth();
        let mut record = load_issuer(&env, &issuer)?;
        if record.active {
            return Err(Error::IssuerActive);
        }
        record.active = true;
        record.suspended_at = 0;
        record.suspend_reason = zero_hash(&env);
        save_issuer(&env, &record);
        bump_instance(&env);
        IssuerReinstatedEvent {
            issuer,
            at: env.ledger().timestamp(),
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ issuers and subjects

    /// Writes an attestation and returns its id (ids start at 1). Both the
    /// issuer and the subject must sign. `doc_hash` is the SHA-256 of the
    /// document, which stays off chain. Each document hash can be attested
    /// once.
    pub fn attest(
        env: Env,
        issuer: Address,
        subject: Address,
        category: Category,
        doc_hash: BytesN<32>,
        valid_until: Option<u64>,
    ) -> Result<u64, Error> {
        // Checked before auth: the same address cannot sign twice in one
        // call, and nobody may attest their own milestones.
        if issuer == subject {
            return Err(Error::SelfAttestation);
        }
        issuer.require_auth();
        subject.require_auth();

        let mut record = load_issuer(&env, &issuer)?;
        if !record.active {
            return Err(Error::IssuerSuspended);
        }
        if !record.categories.contains(category) {
            return Err(Error::CategoryNotAllowed);
        }
        if is_zero(&doc_hash) {
            return Err(Error::InvalidHash);
        }
        let now = env.ledger().timestamp();
        if let Some(until) = valid_until {
            if until <= now {
                return Err(Error::InvalidExpiry);
            }
        }
        let doc_key = DataKey::Doc(doc_hash.clone());
        if env.storage().persistent().has(&doc_key) {
            return Err(Error::DuplicateDocument);
        }
        let mut ids = subject_ids(&env, &subject);
        if ids.len() >= MAX_PER_SUBJECT {
            return Err(Error::SubjectLimitReached);
        }

        let id = env
            .storage()
            .instance()
            .get::<_, u64>(&DataKey::AttCount)
            .unwrap_or(0)
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::AttCount, &id);
        bump_instance(&env);

        record.attestations = record.attestations.checked_add(1).ok_or(Error::Overflow)?;
        save_issuer(&env, &record);

        let att = Attestation {
            id,
            issuer: issuer.clone(),
            subject: subject.clone(),
            category,
            doc_hash: doc_hash.clone(),
            issued_at: now,
            valid_until,
            revoked: false,
            revoked_at: 0,
            revoke_reason: zero_hash(&env),
            hidden: false,
        };
        save_att(&env, &att);
        ids.push_back(id);
        set_persistent(&env, &DataKey::Subject(subject.clone()), &ids);
        set_persistent(&env, &doc_key, &id);

        AttestedEvent {
            id,
            subject,
            issuer,
            category,
            doc_hash,
            valid_until,
        }
        .publish(&env);
        Ok(id)
    }

    /// The issuer that wrote attestation `id` revokes it. Works even while
    /// the issuer is suspended. `reason_hash` is the SHA-256 of the written
    /// reason, which stays off chain.
    pub fn revoke(env: Env, id: u64, reason_hash: BytesN<32>) -> Result<(), Error> {
        let mut att = load_att(&env, id)?;
        att.issuer.require_auth();
        if att.revoked {
            return Err(Error::AlreadyRevoked);
        }
        let now = env.ledger().timestamp();
        att.revoked = true;
        att.revoked_at = now;
        att.revoke_reason = reason_hash.clone();
        save_att(&env, &att);
        bump_instance(&env);
        RevokedEvent {
            id,
            issuer: att.issuer,
            reason_hash,
            at: now,
        }
        .publish(&env);
        Ok(())
    }

    /// The subject hides (`true`) or shows again (`false`) one of their
    /// attestations in `packet` and `summary`. The issuer's record, its
    /// event history and `verify` are not affected.
    pub fn set_hidden(env: Env, id: u64, hidden: bool) -> Result<(), Error> {
        let mut att = load_att(&env, id)?;
        att.subject.require_auth();
        if att.hidden == hidden {
            return Err(Error::VisibilityUnchanged);
        }
        att.hidden = hidden;
        save_att(&env, &att);
        bump_instance(&env);
        VisibilityEvent {
            id,
            subject: att.subject,
            hidden,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ verification

    /// Checks a document the subject chose to reveal. The verifier computes
    /// the SHA-256 of the file locally and passes it here.
    pub fn verify(env: Env, id: u64, doc_hash: BytesN<32>) -> Result<Status, Error> {
        let att = load_att(&env, id)?;
        if att.doc_hash != doc_hash {
            return Ok(Status::Mismatch);
        }
        let issuer = load_issuer(&env, &att.issuer)?;
        Ok(status_of(&env, &att, issuer.active))
    }

    /// The attestation id for a document hash, if one was written. Lets a
    /// verifier who only has the file find the record.
    pub fn find_by_hash(env: Env, doc_hash: BytesN<32>) -> Option<u64> {
        get_persistent(&env, &DataKey::Doc(doc_hash))
    }

    /// One attestation with its current status and issuer name.
    pub fn get(env: Env, id: u64) -> Result<AttestationView, Error> {
        let att = load_att(&env, id)?;
        let issuer = load_issuer(&env, &att.issuer)?;
        Ok(view_of(&env, att, &issuer))
    }

    /// A page of the subject's visible attestations, oldest first, optionally
    /// only one category. `start` is a position in the subject's list (0 for
    /// the first page, then the returned `next`). `limit` is clamped to
    /// 1..=20.
    pub fn packet(
        env: Env,
        subject: Address,
        category: Option<Category>,
        start: u32,
        limit: u32,
    ) -> Page {
        let limit = limit.clamp(1, MAX_PAGE);
        let ids = subject_ids(&env, &subject);
        let len = ids.len();
        let mut cache = IssuerCache::new(&env);
        let mut items = Vec::new(&env);
        let mut i = start;
        let scan_end = start.saturating_add(MAX_SCAN).min(len);
        while i < scan_end && items.len() < limit {
            let id = ids.get_unchecked(i);
            i += 1;
            let att = match load_att(&env, id) {
                Ok(a) => a,
                Err(_) => continue,
            };
            if att.hidden {
                continue;
            }
            if let Some(c) = category {
                if att.category != c {
                    continue;
                }
            }
            let issuer = cache.get(&env, &att.issuer);
            items.push_back(view_of(&env, att, &issuer));
        }
        let next = i;
        Page {
            items,
            next,
            done: next >= len,
        }
    }

    /// Counts per category over the subject's most recent 60 attestations.
    /// Hidden ones are counted only in `hidden`.
    pub fn summary(env: Env, subject: Address) -> Summary {
        let ids = subject_ids(&env, &subject);
        let total = ids.len();
        let scanned = total.min(SUMMARY_SCAN);
        let mut cache = IssuerCache::new(&env);

        let mut valid = [0u32; 6];
        let mut streak = [0u32; 6];
        let mut broken = [false; 6];
        let mut latest = [0u64; 6];
        let (mut hidden, mut revoked, mut expired, mut suspended) = (0u32, 0u32, 0u32, 0u32);

        // Walk back from the most recent.
        let mut k = 0;
        while k < scanned {
            let id = ids.get_unchecked(total - 1 - k);
            k += 1;
            let att = match load_att(&env, id) {
                Ok(a) => a,
                Err(_) => continue,
            };
            if att.hidden {
                hidden += 1;
                continue;
            }
            let c = att.category.index();
            let issuer = cache.get(&env, &att.issuer);
            match status_of(&env, &att, issuer.active) {
                Status::Valid => {
                    valid[c] += 1;
                    if !broken[c] {
                        streak[c] += 1;
                    }
                    if latest[c] == 0 {
                        latest[c] = att.issued_at;
                    }
                }
                Status::Revoked => {
                    revoked += 1;
                    broken[c] = true;
                }
                Status::Expired => {
                    expired += 1;
                    broken[c] = true;
                }
                Status::IssuerSuspended => {
                    suspended += 1;
                    broken[c] = true;
                }
                Status::Mismatch => {}
            }
        }

        let mut categories = Vec::new(&env);
        let mut all_valid = 0u32;
        for cat in Category::ALL {
            let i = cat.index();
            all_valid += valid[i];
            categories.push_back(CategoryCount {
                category: cat,
                valid: valid[i],
                streak: streak[i],
                latest: latest[i],
            });
        }

        Summary {
            subject,
            total,
            scanned,
            truncated: total > scanned,
            hidden,
            valid: all_valid,
            revoked,
            expired,
            suspended,
            categories,
        }
    }

    // ------------------------------------------------------------ reads

    pub fn issuer(env: Env, issuer: Address) -> Result<Issuer, Error> {
        load_issuer(&env, &issuer)
    }

    pub fn issuer_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get(&DataKey::IssuerCount)
            .unwrap_or(0)
    }

    /// Issuers by registration order, `start` 0-based, `limit` clamped to
    /// 1..=20.
    pub fn issuers(env: Env, start: u32, limit: u32) -> Vec<Issuer> {
        let limit = limit.clamp(1, MAX_PAGE);
        let count = Self::issuer_count(env.clone());
        let end = start.saturating_add(limit).min(count);
        let mut out = Vec::new(&env);
        let mut i = start;
        while i < end {
            if let Some(addr) = get_persistent::<Address>(&env, &DataKey::IssuerAt(i)) {
                if let Ok(rec) = load_issuer(&env, &addr) {
                    out.push_back(rec);
                }
            }
            i += 1;
        }
        out
    }

    /// Attestations written (also the highest id).
    pub fn count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::AttCount)
            .unwrap_or(0)
    }

    /// Attestations ever written for `subject`, hidden ones included.
    pub fn subject_count(env: Env, subject: Address) -> u32 {
        subject_ids(&env, &subject).len()
    }
}

#[cfg(test)]
mod test;
