#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Events as _, Ledger, MockAuth, MockAuthInvoke},
    vec, Address, BytesN, Env, Event, IntoVal, String, Symbol, Val,
};

const START: u64 = 1_780_000_000;
const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    client: ReentryAttestClient<'a>,
    contract: Address,
    admin: Address,
    /// Fictional reentry program: check-ins and classes.
    program: Address,
    /// Fictional employer: employment and work search.
    employer: Address,
    /// Fictional supervision office: check-ins.
    office: Address,
    /// Pseudonymous participant address.
    subject: Address,
}

fn s(env: &Env, v: &str) -> String {
    String::from_str(env, v)
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

/// A distinct non-zero hash for index `n`.
fn hn(env: &Env, n: u32) -> BytesN<32> {
    let mut a = [0u8; 32];
    a[0] = 0xAA;
    a[28..32].copy_from_slice(&n.to_be_bytes());
    BytesN::from_array(env, &a)
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let admin = Address::generate(&env);
    let contract = env.register(ReentryAttest, (admin.clone(),));
    let client = ReentryAttestClient::new(&env, &contract);

    let program = Address::generate(&env);
    let employer = Address::generate(&env);
    let office = Address::generate(&env);
    let subject = Address::generate(&env);

    client.register_issuer(
        &program,
        &s(&env, "Second Step Reentry Program (fictional)"),
        &IssuerKind::Program,
        &vec![&env, Category::CheckIn, Category::Class],
    );
    client.register_issuer(
        &employer,
        &s(&env, "Riverside Fabrication (fictional)"),
        &IssuerKind::Employer,
        &vec![&env, Category::Employment, Category::WorkSearch],
    );
    client.register_issuer(
        &office,
        &s(&env, "District 4 Supervision Office (fictional)"),
        &IssuerKind::SupervisionOffice,
        &vec![&env, Category::CheckIn],
    );

    Setup {
        env,
        client,
        contract,
        admin,
        program,
        employer,
        office,
        subject,
    }
}

fn attest(st: &Setup, issuer: &Address, cat: Category, hash: &BytesN<32>) -> u64 {
    st.client.attest(issuer, &st.subject, &cat, hash, &None)
}

fn mock(
    env: &Env,
    who: &Address,
    contract: &Address,
    f: &'static str,
    args: soroban_sdk::Vec<Val>,
) {
    env.mock_auths(&[MockAuth {
        address: who,
        invoke: &MockAuthInvoke {
            contract,
            fn_name: f,
            args,
            sub_invokes: &[],
        },
    }]);
}

/// A call that failed because a required signature was missing: the host
/// aborts, so it is never a contract `Error`.
fn assert_auth_failure<T: core::fmt::Debug, E: core::fmt::Debug>(r: Result<T, Result<Error, E>>) {
    assert!(
        matches!(r, Err(Err(_))),
        "expected an auth failure, got {r:?}"
    );
}

// ---------------------------------------------------------------- setup and admin

#[test]
fn constructor_sets_admin_and_empty_state() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let contract = env.register(ReentryAttest, (admin.clone(),));
    let client = ReentryAttestClient::new(&env, &contract);
    assert_eq!(client.admin(), admin);
    assert_eq!(client.count(), 0);
    assert_eq!(client.issuer_count(), 0);
    assert_eq!(client.issuers(&0, &10).len(), 0);
}

#[test]
fn register_issuer_stores_record_lists_it_and_emits_event() {
    let st = setup();
    let rec = st.client.issuer(&st.program);
    assert_eq!(rec.address, st.program);
    assert_eq!(rec.kind, IssuerKind::Program);
    assert!(rec.active);
    assert_eq!(rec.registered_at, START);
    assert_eq!(rec.attestations, 0);
    assert_eq!(
        rec.categories,
        vec![&st.env, Category::CheckIn, Category::Class]
    );
    assert_eq!(st.client.issuer_count(), 3);
    let page = st.client.issuers(&1, &20);
    assert_eq!(page.len(), 2);
    assert_eq!(page.get_unchecked(0).address, st.employer);
    assert_eq!(page.get_unchecked(1).address, st.office);

    let carol = Address::generate(&st.env);
    let name = s(&st.env, "Hope Housing (fictional)");
    let cats = vec![&st.env, Category::Housing];
    st.client
        .register_issuer(&carol, &name, &IssuerKind::HousingProvider, &cats);
    let last = st.env.events().all().events().last().unwrap().clone();
    let expected = IssuerRegisteredEvent {
        issuer: carol,
        name,
        kind: IssuerKind::HousingProvider,
        categories: cats,
    };
    assert_eq!(last, expected.to_xdr(&st.env, &st.contract));
}

#[test]
fn register_issuer_requires_admin_signature() {
    let st = setup();
    let stranger = Address::generate(&st.env);
    let newcomer = Address::generate(&st.env);
    let name = s(&st.env, "Fake Office");
    let cats = vec![&st.env, Category::CheckIn];
    let args: soroban_sdk::Vec<Val> = (
        newcomer.clone(),
        name.clone(),
        IssuerKind::SupervisionOffice,
        cats.clone(),
    )
        .into_val(&st.env);
    mock(&st.env, &stranger, &st.contract, "register_issuer", args);
    let r = st
        .client
        .try_register_issuer(&newcomer, &name, &IssuerKind::SupervisionOffice, &cats);
    assert_auth_failure(r);
    assert_eq!(st.client.issuer_count(), 3);
}

#[test]
fn register_issuer_rejects_duplicates_and_bad_input() {
    let st = setup();
    let cats = vec![&st.env, Category::CheckIn];
    assert_eq!(
        st.client.try_register_issuer(
            &st.program,
            &s(&st.env, "Again"),
            &IssuerKind::Program,
            &cats
        ),
        Err(Ok(Error::IssuerExists))
    );
    let x = Address::generate(&st.env);
    assert_eq!(
        st.client
            .try_register_issuer(&x, &s(&st.env, ""), &IssuerKind::Program, &cats),
        Err(Ok(Error::InvalidName))
    );
    let long = s(&st.env, &"x".repeat(65));
    assert_eq!(
        st.client
            .try_register_issuer(&x, &long, &IssuerKind::Program, &cats),
        Err(Ok(Error::InvalidName))
    );
    assert_eq!(
        st.client.try_register_issuer(
            &x,
            &s(&st.env, "Ok name"),
            &IssuerKind::Program,
            &soroban_sdk::Vec::new(&st.env)
        ),
        Err(Ok(Error::InvalidCategories))
    );
    assert_eq!(
        st.client.try_register_issuer(
            &x,
            &s(&st.env, "Ok name"),
            &IssuerKind::Program,
            &vec![&st.env, Category::Class, Category::Class]
        ),
        Err(Ok(Error::InvalidCategories))
    );
    // A 64-byte name is the maximum and is fine.
    st.client.register_issuer(
        &x,
        &s(&st.env, &"y".repeat(64)),
        &IssuerKind::Program,
        &cats,
    );
}

#[test]
fn update_issuer_changes_allowed_categories() {
    let st = setup();
    assert_eq!(
        st.client.try_attest(
            &st.office,
            &st.subject,
            &Category::Treatment,
            &h(&st.env, 1),
            &None
        ),
        Err(Ok(Error::CategoryNotAllowed))
    );
    st.client.update_issuer(
        &st.office,
        &s(&st.env, "District 4 Office (fictional)"),
        &IssuerKind::SupervisionOffice,
        &vec![&st.env, Category::CheckIn, Category::Treatment],
    );
    let id = st.client.attest(
        &st.office,
        &st.subject,
        &Category::Treatment,
        &h(&st.env, 1),
        &None,
    );
    assert_eq!(
        st.client.get(&id).issuer_name,
        s(&st.env, "District 4 Office (fictional)")
    );
    let nobody = Address::generate(&st.env);
    assert_eq!(
        st.client.try_update_issuer(
            &nobody,
            &s(&st.env, "x"),
            &IssuerKind::Program,
            &vec![&st.env, Category::Class]
        ),
        Err(Ok(Error::IssuerNotFound))
    );
}

#[test]
fn set_admin_needs_both_signatures() {
    let st = setup();
    let next = Address::generate(&st.env);
    // Only the current admin signs: the new admin's signature is missing.
    let args: soroban_sdk::Vec<Val> = (next.clone(),).into_val(&st.env);
    mock(&st.env, &st.admin, &st.contract, "set_admin", args);
    assert_auth_failure(st.client.try_set_admin(&next));
    assert_eq!(st.client.admin(), st.admin);

    st.env.mock_all_auths();
    assert_eq!(
        st.client.try_set_admin(&st.admin),
        Err(Ok(Error::SameAdmin))
    );
    st.client.set_admin(&next);
    let auths = st.env.auths();
    assert_eq!(auths.len(), 2);
    assert_eq!(auths[0].0, st.admin);
    assert_eq!(auths[1].0, next);
    assert_eq!(st.client.admin(), next);
}

// ---------------------------------------------------------------- attest

#[test]
fn attest_records_both_signatures() {
    let st = setup();
    let id = attest(&st, &st.program, Category::Class, &h(&st.env, 9));
    assert_eq!(id, 1);
    let auths = st.env.auths();
    assert_eq!(auths.len(), 2);
    let signers: std::vec::Vec<Address> = auths.iter().map(|a| a.0.clone()).collect();
    assert!(signers.contains(&st.program));
    assert!(signers.contains(&st.subject));
    for (_, inv) in auths.iter() {
        match &inv.function {
            AuthorizedFunction::Contract((addr, func, args)) => {
                assert_eq!(addr, &st.contract);
                assert_eq!(func, &Symbol::new(&st.env, "attest"));
                let expected: soroban_sdk::Vec<Val> = (
                    st.program.clone(),
                    st.subject.clone(),
                    Category::Class,
                    h(&st.env, 9),
                    Option::<u64>::None,
                )
                    .into_val(&st.env);
                assert_eq!(args, &expected);
            }
            _ => panic!("unexpected auth"),
        }
    }

    let v = st.client.get(&id);
    assert_eq!(v.status, Status::Valid);
    assert_eq!(v.issuer_kind, IssuerKind::Program);
    assert_eq!(v.attestation.subject, st.subject);
    assert_eq!(v.attestation.issued_at, START);
    assert!(!v.attestation.revoked);
    assert!(!v.attestation.hidden);
    assert_eq!(st.client.issuer(&st.program).attestations, 1);
    assert_eq!(st.client.count(), 1);
    assert_eq!(st.client.subject_count(&st.subject), 1);
}

#[test]
fn attest_without_subject_consent_fails() {
    let st = setup();
    let args: soroban_sdk::Vec<Val> = (
        st.program.clone(),
        st.subject.clone(),
        Category::CheckIn,
        h(&st.env, 3),
        Option::<u64>::None,
    )
        .into_val(&st.env);
    // Only the issuer signs.
    mock(&st.env, &st.program, &st.contract, "attest", args);
    let r = st.client.try_attest(
        &st.program,
        &st.subject,
        &Category::CheckIn,
        &h(&st.env, 3),
        &None,
    );
    assert_auth_failure(r);
    assert_eq!(st.client.count(), 0);
    assert_eq!(st.client.subject_count(&st.subject), 0);
}

#[test]
fn attest_without_issuer_signature_fails() {
    let st = setup();
    let args: soroban_sdk::Vec<Val> = (
        st.program.clone(),
        st.subject.clone(),
        Category::CheckIn,
        h(&st.env, 3),
        Option::<u64>::None,
    )
        .into_val(&st.env);
    // Only the subject signs: a person cannot attest their own milestones
    // under an issuer's name.
    mock(&st.env, &st.subject, &st.contract, "attest", args);
    let r = st.client.try_attest(
        &st.program,
        &st.subject,
        &Category::CheckIn,
        &h(&st.env, 3),
        &None,
    );
    assert_auth_failure(r);
    assert_eq!(st.client.count(), 0);
}

#[test]
fn attest_rejects_bad_input() {
    let st = setup();
    let stranger = Address::generate(&st.env);
    assert_eq!(
        st.client.try_attest(
            &stranger,
            &st.subject,
            &Category::CheckIn,
            &h(&st.env, 1),
            &None
        ),
        Err(Ok(Error::IssuerNotFound))
    );
    assert_eq!(
        st.client.try_attest(
            &st.employer,
            &st.subject,
            &Category::CheckIn,
            &h(&st.env, 1),
            &None
        ),
        Err(Ok(Error::CategoryNotAllowed))
    );
    assert_eq!(
        st.client.try_attest(
            &st.program,
            &st.subject,
            &Category::Class,
            &h(&st.env, 0),
            &None
        ),
        Err(Ok(Error::InvalidHash))
    );
    assert_eq!(
        st.client.try_attest(
            &st.program,
            &st.subject,
            &Category::Class,
            &h(&st.env, 1),
            &Some(START)
        ),
        Err(Ok(Error::InvalidExpiry))
    );
    assert_eq!(
        st.client.try_attest(
            &st.program,
            &st.program,
            &Category::Class,
            &h(&st.env, 1),
            &None
        ),
        Err(Ok(Error::SelfAttestation))
    );
    assert_eq!(st.client.count(), 0);
}

#[test]
fn same_document_cannot_be_attested_twice() {
    let st = setup();
    let id = attest(&st, &st.program, Category::CheckIn, &h(&st.env, 5));
    let other = Address::generate(&st.env);
    // Not by another issuer, and not for another subject.
    assert_eq!(
        st.client.try_attest(
            &st.office,
            &st.subject,
            &Category::CheckIn,
            &h(&st.env, 5),
            &None
        ),
        Err(Ok(Error::DuplicateDocument))
    );
    assert_eq!(
        st.client.try_attest(
            &st.program,
            &other,
            &Category::CheckIn,
            &h(&st.env, 5),
            &None
        ),
        Err(Ok(Error::DuplicateDocument))
    );
    assert_eq!(st.client.find_by_hash(&h(&st.env, 5)), Some(id));
    assert_eq!(st.client.find_by_hash(&h(&st.env, 6)), None);
}

#[test]
fn attest_emits_event_with_subject_topic() {
    let st = setup();
    let until = START + 90 * DAY;
    let id = st.client.attest(
        &st.employer,
        &st.subject,
        &Category::Employment,
        &h(&st.env, 4),
        &Some(until),
    );
    let last = st.env.events().all().events().last().unwrap().clone();
    let expected = AttestedEvent {
        id,
        subject: st.subject.clone(),
        issuer: st.employer.clone(),
        category: Category::Employment,
        doc_hash: h(&st.env, 4),
        valid_until: Some(until),
    };
    assert_eq!(last, expected.to_xdr(&st.env, &st.contract));
}

// ---------------------------------------------------------------- verify

#[test]
fn verify_valid_and_mismatch() {
    let st = setup();
    let id = attest(&st, &st.office, Category::CheckIn, &h(&st.env, 7));
    assert_eq!(st.client.verify(&id, &h(&st.env, 7)), Status::Valid);
    assert_eq!(st.client.verify(&id, &h(&st.env, 8)), Status::Mismatch);
    assert_eq!(
        st.client.try_verify(&99, &h(&st.env, 7)),
        Err(Ok(Error::NotFound))
    );
    assert_eq!(st.client.try_get(&99), Err(Ok(Error::NotFound)));
    // verify needs no signature from anyone.
    assert_eq!(st.env.auths().len(), 0);
}

#[test]
fn verify_expires_at_valid_until() {
    let st = setup();
    let until = START + 30 * DAY;
    let id = st.client.attest(
        &st.employer,
        &st.subject,
        &Category::Employment,
        &h(&st.env, 2),
        &Some(until),
    );
    st.env.ledger().set_timestamp(until - 1);
    assert_eq!(st.client.verify(&id, &h(&st.env, 2)), Status::Valid);
    st.env.ledger().set_timestamp(until);
    assert_eq!(st.client.verify(&id, &h(&st.env, 2)), Status::Expired);
    // A wrong document still reads Mismatch, not Expired.
    assert_eq!(st.client.verify(&id, &h(&st.env, 3)), Status::Mismatch);
    assert_eq!(st.client.get(&id).status, Status::Expired);
}

// ---------------------------------------------------------------- revoke and hide

#[test]
fn issuer_revokes_with_reason() {
    let st = setup();
    let id = attest(&st, &st.program, Category::Class, &h(&st.env, 1));
    st.env.ledger().set_timestamp(START + DAY);
    st.client.revoke(&id, &h(&st.env, 0xEE));
    assert_eq!(st.env.auths()[0].0, st.program);

    let last = st.env.events().all().events().last().unwrap().clone();
    let expected = RevokedEvent {
        id,
        issuer: st.program.clone(),
        reason_hash: h(&st.env, 0xEE),
        at: START + DAY,
    };
    assert_eq!(last, expected.to_xdr(&st.env, &st.contract));

    let a = st.client.get(&id).attestation;
    assert!(a.revoked);
    assert_eq!(a.revoked_at, START + DAY);
    assert_eq!(a.revoke_reason, h(&st.env, 0xEE));
    assert_eq!(st.client.verify(&id, &h(&st.env, 1)), Status::Revoked);
    assert_eq!(
        st.client.try_revoke(&id, &h(&st.env, 0xEE)),
        Err(Ok(Error::AlreadyRevoked))
    );
    assert_eq!(
        st.client.try_revoke(&42, &h(&st.env, 0xEE)),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn only_the_writing_issuer_can_revoke() {
    let st = setup();
    let id = attest(&st, &st.program, Category::Class, &h(&st.env, 1));
    let args: soroban_sdk::Vec<Val> = (id, h(&st.env, 0xEE)).into_val(&st.env);
    for wrong in [&st.office, &st.subject, &st.admin] {
        mock(&st.env, wrong, &st.contract, "revoke", args.clone());
        assert_auth_failure(st.client.try_revoke(&id, &h(&st.env, 0xEE)));
    }
    assert!(!st.client.get(&id).attestation.revoked);
}

#[test]
fn subject_hides_and_unhides_without_touching_the_record() {
    let st = setup();
    let a = attest(&st, &st.program, Category::CheckIn, &h(&st.env, 1));
    let b = attest(&st, &st.program, Category::CheckIn, &h(&st.env, 2));

    st.client.set_hidden(&a, &true);
    assert_eq!(st.env.auths()[0].0, st.subject);
    let last = st.env.events().all().events().last().unwrap().clone();
    let expected = VisibilityEvent {
        id: a,
        subject: st.subject.clone(),
        hidden: true,
    };
    assert_eq!(last, expected.to_xdr(&st.env, &st.contract));
    let page = st.client.packet(&st.subject, &None, &0, &20);
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items.get_unchecked(0).attestation.id, b);

    // The issuer's record is still there and still verifies.
    let rec = st.client.get(&a);
    assert!(rec.attestation.hidden);
    assert_eq!(rec.attestation.issuer, st.program);
    assert_eq!(st.client.verify(&a, &h(&st.env, 1)), Status::Valid);
    assert_eq!(st.client.subject_count(&st.subject), 2);

    let sum = st.client.summary(&st.subject);
    assert_eq!(sum.hidden, 1);
    assert_eq!(sum.valid, 1);

    assert_eq!(
        st.client.try_set_hidden(&a, &true),
        Err(Ok(Error::VisibilityUnchanged))
    );
    st.client.set_hidden(&a, &false);
    assert_eq!(st.client.packet(&st.subject, &None, &0, &20).items.len(), 2);
}

#[test]
fn only_the_subject_can_hide() {
    let st = setup();
    let id = attest(&st, &st.program, Category::CheckIn, &h(&st.env, 1));
    let args: soroban_sdk::Vec<Val> = (id, true).into_val(&st.env);
    for wrong in [&st.program, &st.admin] {
        mock(&st.env, wrong, &st.contract, "set_hidden", args.clone());
        assert_auth_failure(st.client.try_set_hidden(&id, &true));
    }
    assert!(!st.client.get(&id).attestation.hidden);
}

// ---------------------------------------------------------------- suspend

#[test]
fn suspended_issuer_cannot_attest_and_its_records_read_suspended() {
    let st = setup();
    let id = attest(&st, &st.office, Category::CheckIn, &h(&st.env, 1));
    st.env.ledger().set_timestamp(START + 2 * DAY);
    st.client.suspend_issuer(&st.office, &h(&st.env, 0x51));
    assert_eq!(st.env.auths()[0].0, st.admin);
    let last = st.env.events().all().events().last().unwrap().clone();
    let expected = IssuerSuspendedEvent {
        issuer: st.office.clone(),
        reason_hash: h(&st.env, 0x51),
        at: START + 2 * DAY,
    };
    assert_eq!(last, expected.to_xdr(&st.env, &st.contract));

    let rec = st.client.issuer(&st.office);
    assert!(!rec.active);
    assert_eq!(rec.suspended_at, START + 2 * DAY);
    assert_eq!(rec.suspend_reason, h(&st.env, 0x51));

    assert_eq!(
        st.client.verify(&id, &h(&st.env, 1)),
        Status::IssuerSuspended
    );
    assert_eq!(
        st.client.try_attest(
            &st.office,
            &st.subject,
            &Category::CheckIn,
            &h(&st.env, 2),
            &None
        ),
        Err(Ok(Error::IssuerSuspended))
    );
    assert_eq!(
        st.client.try_suspend_issuer(&st.office, &h(&st.env, 0x51)),
        Err(Ok(Error::IssuerSuspended))
    );
    // Other issuers are unaffected.
    attest(&st, &st.program, Category::CheckIn, &h(&st.env, 3));

    st.client.reinstate_issuer(&st.office);
    assert_eq!(st.client.verify(&id, &h(&st.env, 1)), Status::Valid);
    assert_eq!(
        st.client.try_reinstate_issuer(&st.office),
        Err(Ok(Error::IssuerActive))
    );
    let rec = st.client.issuer(&st.office);
    assert!(rec.active);
    assert_eq!(rec.suspended_at, 0);
}

#[test]
fn suspended_issuer_can_still_revoke() {
    let st = setup();
    let id = attest(&st, &st.office, Category::CheckIn, &h(&st.env, 1));
    st.client.suspend_issuer(&st.office, &h(&st.env, 0x51));
    st.client.revoke(&id, &h(&st.env, 0x52));
    // Revoked wins over suspended, so reinstating does not bring it back.
    assert_eq!(st.client.verify(&id, &h(&st.env, 1)), Status::Revoked);
    st.client.reinstate_issuer(&st.office);
    assert_eq!(st.client.verify(&id, &h(&st.env, 1)), Status::Revoked);
}

#[test]
fn suspend_requires_admin_signature() {
    let st = setup();
    let args: soroban_sdk::Vec<Val> = (st.office.clone(), h(&st.env, 1)).into_val(&st.env);
    mock(&st.env, &st.program, &st.contract, "suspend_issuer", args);
    assert_auth_failure(st.client.try_suspend_issuer(&st.office, &h(&st.env, 1)));
    assert!(st.client.issuer(&st.office).active);

    st.env.mock_all_auths();
    let nobody = Address::generate(&st.env);
    assert_eq!(
        st.client.try_suspend_issuer(&nobody, &h(&st.env, 1)),
        Err(Ok(Error::IssuerNotFound))
    );
}

// ---------------------------------------------------------------- packet and summary

#[test]
fn packet_paginates_and_filters_by_category() {
    let st = setup();
    for n in 0..25u32 {
        attest(&st, &st.office, Category::CheckIn, &hn(&st.env, n));
        if n % 5 == 0 {
            attest(&st, &st.program, Category::Class, &hn(&st.env, 1000 + n));
        }
    }
    assert_eq!(st.client.subject_count(&st.subject), 30);

    let p1 = st.client.packet(&st.subject, &None, &0, &50);
    assert_eq!(p1.items.len(), MAX_PAGE);
    assert!(!p1.done);
    let p2 = st.client.packet(&st.subject, &None, &p1.next, &50);
    assert_eq!(p2.items.len(), 10);
    assert!(p2.done);
    // Oldest first, no gaps, no repeats.
    assert_eq!(p1.items.get_unchecked(0).attestation.id, 1);
    assert_eq!(p2.items.last_unchecked().attestation.id, 30);

    let classes = st
        .client
        .packet(&st.subject, &Some(Category::Class), &0, &20);
    assert_eq!(classes.items.len(), 5);
    assert!(classes.done);
    for v in classes.items.iter() {
        assert_eq!(v.attestation.category, Category::Class);
        assert_eq!(
            v.issuer_name,
            s(&st.env, "Second Step Reentry Program (fictional)")
        );
    }
    let none = st
        .client
        .packet(&st.subject, &Some(Category::Housing), &0, &20);
    assert_eq!(none.items.len(), 0);
    assert!(none.done);

    // Start past the end, and a stranger with no list.
    let past = st.client.packet(&st.subject, &None, &999, &20);
    assert_eq!(past.items.len(), 0);
    assert!(past.done);
    let stranger = Address::generate(&st.env);
    assert!(st.client.packet(&stranger, &None, &0, &20).done);
}

#[test]
fn summary_counts_valid_and_streak() {
    let st = setup();
    // Six check-ins. The second one gets revoked, so the current streak is
    // the four most recent.
    let mut ids = std::vec::Vec::new();
    for n in 0..6u32 {
        st.env
            .ledger()
            .set_timestamp(START + u64::from(n) * 7 * DAY);
        ids.push(attest(&st, &st.office, Category::CheckIn, &hn(&st.env, n)));
    }
    st.client.revoke(&ids[1], &h(&st.env, 0x11));
    // One work-search entry that has expired.
    st.client.attest(
        &st.employer,
        &st.subject,
        &Category::WorkSearch,
        &h(&st.env, 0x22),
        &Some(START + 36 * DAY),
    );
    st.env.ledger().set_timestamp(START + 40 * DAY);
    // A current employment letter.
    attest(&st, &st.employer, Category::Employment, &h(&st.env, 0x33));

    let sum = st.client.summary(&st.subject);
    assert_eq!(sum.subject, st.subject);
    assert_eq!(sum.total, 8);
    assert_eq!(sum.scanned, 8);
    assert!(!sum.truncated);
    assert_eq!(sum.valid, 6);
    assert_eq!(sum.revoked, 1);
    assert_eq!(sum.expired, 1);
    assert_eq!(sum.suspended, 0);
    assert_eq!(sum.categories.len(), CATEGORY_COUNT);

    let check = sum.categories.get_unchecked(Category::CheckIn as u32);
    assert_eq!(check.category, Category::CheckIn);
    assert_eq!(check.valid, 5);
    assert_eq!(check.streak, 4);
    assert_eq!(check.latest, START + 35 * DAY);

    let work = sum.categories.get_unchecked(Category::WorkSearch as u32);
    assert_eq!(work.valid, 0);
    assert_eq!(work.streak, 0);
    assert_eq!(work.latest, 0);

    let job = sum.categories.get_unchecked(Category::Employment as u32);
    assert_eq!(job.valid, 1);
    assert_eq!(job.streak, 1);
    assert_eq!(job.latest, START + 40 * DAY);
}

#[test]
fn summary_breaks_streak_on_suspended_issuer_and_truncates() {
    let st = setup();
    st.env.cost_estimate().budget().reset_unlimited();
    for n in 0..(SUMMARY_SCAN + 5) {
        attest(&st, &st.program, Category::CheckIn, &hn(&st.env, n));
    }
    // The latest check-in comes from an office that then gets suspended.
    attest(&st, &st.office, Category::CheckIn, &h(&st.env, 0x77));
    st.client.suspend_issuer(&st.office, &h(&st.env, 0x78));

    let sum = st.client.summary(&st.subject);
    assert_eq!(sum.total, SUMMARY_SCAN + 6);
    assert_eq!(sum.scanned, SUMMARY_SCAN);
    assert!(sum.truncated);
    assert_eq!(sum.suspended, 1);
    let check = sum.categories.get_unchecked(Category::CheckIn as u32);
    assert_eq!(check.valid, SUMMARY_SCAN - 1);
    assert_eq!(check.streak, 0);
}

#[test]
fn subject_list_is_capped() {
    let st = setup();
    st.env.cost_estimate().budget().reset_unlimited();
    for n in 0..MAX_PER_SUBJECT {
        attest(&st, &st.office, Category::CheckIn, &hn(&st.env, n));
    }
    assert_eq!(st.client.subject_count(&st.subject), MAX_PER_SUBJECT);
    assert_eq!(
        st.client.try_attest(
            &st.office,
            &st.subject,
            &Category::CheckIn,
            &h(&st.env, 0x01),
            &None
        ),
        Err(Ok(Error::SubjectLimitReached))
    );
    // Another participant is not affected.
    let other = Address::generate(&st.env);
    st.client.attest(
        &st.office,
        &other,
        &Category::CheckIn,
        &h(&st.env, 0x01),
        &None,
    );
}

#[test]
fn page_limits_are_clamped() {
    let st = setup();
    // limit 0 still returns one item; limits above 20 return 20.
    assert_eq!(st.client.issuers(&0, &0).len(), 1);
    assert_eq!(st.client.issuers(&0, &1000).len(), 3);
    assert_eq!(st.client.issuers(&3, &5).len(), 0);
    attest(&st, &st.office, Category::CheckIn, &h(&st.env, 1));
    attest(&st, &st.office, Category::CheckIn, &h(&st.env, 2));
    let p = st.client.packet(&st.subject, &None, &0, &0);
    assert_eq!(p.items.len(), 1);
    assert_eq!(p.next, 1);
    assert!(!p.done);
}

// ---------------------------------------------------------------- full story

#[test]
fn full_story_from_consent_to_verifier() {
    let st = setup();
    let verifier_doc = h(&st.env, 0x42);

    // Week 1 to 3: the supervision office logs check-ins, the program logs a
    // class, the employer logs a job offer valid for 90 days. Every one is
    // co-signed by the participant.
    let c1 = attest(&st, &st.office, Category::CheckIn, &h(&st.env, 0x01));
    st.env.ledger().set_timestamp(START + 7 * DAY);
    let c2 = attest(&st, &st.office, Category::CheckIn, &h(&st.env, 0x02));
    let class = attest(&st, &st.program, Category::Class, &verifier_doc);
    st.env.ledger().set_timestamp(START + 14 * DAY);
    let job = st.client.attest(
        &st.employer,
        &st.subject,
        &Category::Employment,
        &h(&st.env, 0x03),
        &Some(START + 104 * DAY),
    );
    assert_eq!((c1, c2, class, job), (1, 2, 3, 4));

    // The participant hides a check-in they do not want in their packet.
    st.client.set_hidden(&c1, &true);

    // A housing office asks for proof of the class. The participant shares
    // only that certificate. The office hashes it locally and checks.
    let found = st.client.find_by_hash(&verifier_doc).unwrap();
    assert_eq!(found, class);
    assert_eq!(st.client.verify(&found, &verifier_doc), Status::Valid);
    // An edited copy fails.
    assert_eq!(
        st.client.verify(&found, &h(&st.env, 0x43)),
        Status::Mismatch
    );

    let page = st.client.packet(&st.subject, &None, &0, &20);
    assert_eq!(page.items.len(), 3);
    assert!(page.done);

    // The employer later withdraws the offer letter.
    st.env.ledger().set_timestamp(START + 30 * DAY);
    st.client.revoke(&job, &h(&st.env, 0x99));
    assert_eq!(st.client.verify(&job, &h(&st.env, 0x03)), Status::Revoked);

    let sum = st.client.summary(&st.subject);
    assert_eq!(sum.total, 4);
    assert_eq!(sum.hidden, 1);
    assert_eq!(sum.valid, 2);
    assert_eq!(sum.revoked, 1);
    assert_eq!(
        sum.categories
            .get_unchecked(Category::CheckIn as u32)
            .streak,
        1
    );
    assert_eq!(st.client.issuer(&st.office).attestations, 2);
}

#[test]
fn compiled_wasm_smoke() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts/reentry_attest.wasm");
    let Ok(wasm) = std::fs::read(&path) else {
        std::println!("skipping: {} not built", path.display());
        return;
    };
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let admin = Address::generate(&env);
    let contract = env.register(wasm.as_slice(), (admin.clone(),));
    let client = ReentryAttestClient::new(&env, &contract);
    assert_eq!(client.admin(), admin);

    let issuer = Address::generate(&env);
    let subject = Address::generate(&env);
    client.register_issuer(
        &issuer,
        &s(&env, "Demo Program (fictional)"),
        &IssuerKind::Program,
        &vec![&env, Category::CheckIn],
    );
    let id = client.attest(&issuer, &subject, &Category::CheckIn, &h(&env, 5), &None);
    assert_eq!(client.verify(&id, &h(&env, 5)), Status::Valid);
    assert_eq!(client.verify(&id, &h(&env, 6)), Status::Mismatch);
    assert_eq!(client.summary(&subject).valid, 1);
}
