//! TLS identity and configuration (LAN-007).
//!
//! The self-signed certificate is kept in the data directory, and the fingerprint is the SHA-256
//! of its DER as lowercase hex, exactly as LocalSend's HTTPS mode defines it. A client pins the
//! peer's certificate by that fingerprint (TOFU): the user approves it the first time, and from
//! then on a fingerprint that does not match the record is refused.

use std::future::Future;
use std::io;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use axum_server::accept::Accept;
use axum_server::tls_rustls::{RustlsAcceptor, RustlsConfig};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::CryptoProvider;
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, Error as TlsError, SignatureScheme};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio_rustls::server::TlsStream;

use crate::checksum::hex_lower;
use crate::error::{LanError, Result};

/// This machine's TLS identity: the self-signed certificate and its private key, both DER,
/// plus the certificate's fingerprint.
#[derive(Clone)]
pub struct Identity {
    pub cert_der: Vec<u8>,
    pub key_der: Vec<u8>,
    pub fingerprint: String,
}

impl Identity {
    /// Loads the self-signed identity from the data directory, generating and storing it the
    /// first time.
    pub fn load_or_create(dir: &Path) -> Result<Self> {
        let cert_path = dir.join("device-cert.der");
        let key_path = dir.join("device-key.der");
        if let (Ok(cert_der), Ok(key_der)) = (std::fs::read(&cert_path), std::fs::read(&key_path)) {
            let fingerprint = hex_lower(&Sha256::digest(&cert_der));
            return Ok(Self {
                cert_der,
                key_der,
                fingerprint,
            });
        }

        let certified = rcgen::generate_simple_self_signed(vec!["clashnova.local".to_string()])
            .map_err(|e| LanError::Config(format!("生成自签证书失败: {e}")))?;
        let cert_der = certified.cert.der().to_vec();
        let key_der = certified.key_pair.serialize_der();
        let _ = std::fs::write(&cert_path, &cert_der);
        let _ = std::fs::write(&key_path, &key_der);
        let fingerprint = hex_lower(&Sha256::digest(&cert_der));
        Ok(Self {
            cert_der,
            key_der,
            fingerprint,
        })
    }
}

/// The receiver's TLS configuration, for axum-server.
///
/// `ServerConfig` has to be built with the aws-lc-rs provider named **explicitly**; `from_der`
/// will not do, because it leans on rustls's process-default provider. This app links in both
/// ring (the proxy core) and aws-lc-rs, so there is no unambiguous default and
/// `ServerConfig::builder()` panics with "no process-level CryptoProvider" - which means the
/// receiver silently never comes up.
///
/// mTLS is **required**: a peer that presents no client certificate fails the handshake. Neither
/// side's certificate chains to a CA (both are self-signed), so `verify_client_cert` accepts any
/// certificate - but rustls still checks the handshake signature, which proves the peer holds that
/// certificate's private key. Trust itself is decided in the application layer, TOFU against the
/// verified certificate fingerprint (see [`PeerCertAcceptor`]), and no longer from the
/// fingerprint a peer claims in the request body.
pub async fn server_config(identity: &Identity) -> Result<RustlsConfig> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let certs = vec![CertificateDer::from(identity.cert_der.clone())];
    let key = PrivateKeyDer::Pkcs8(identity.key_der.clone().into());
    let verifier = Arc::new(AnyClientCertVerifier {
        provider: provider.clone(),
    });
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| LanError::Config(e.to_string()))?
        .with_client_cert_verifier(verifier)
        .with_single_cert(certs, key)
        .map_err(|e| LanError::Config(e.to_string()))?;
    Ok(RustlsConfig::from_config(Arc::new(config)))
}

/// Builds the HTTP(S) client the LAN transfer uses.
///
/// It always bypasses the system proxy: the LAN is reached directly (LAN-009 in the design doc),
/// and a connection to a local address must not be intercepted by the proxy either.
/// Under `use_tls` the peer's self-signed certificate is pinned by fingerprint: with
/// `expected_fingerprint` as `Some` the peer's certificate SHA-256 has to match, and as `None`
/// the connection is encrypted but the identity is unchecked - the first probe, fetching /info.
///
/// The receiver now **requires** mTLS, so under `use_tls` this machine's own `identity` has to be
/// presented: the fingerprint the receiver verifies from it is what it decides trust on. With
/// `identity` as `None` nothing is presented, which is only the cleartext and anonymous test case.
pub fn client(
    use_tls: bool,
    expected_fingerprint: Option<String>,
    identity: Option<&Identity>,
) -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3));
    if use_tls {
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let verifier = Arc::new(FingerprintVerifier {
            expected: expected_fingerprint,
            provider: provider.clone(),
        });
        let config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| LanError::Config(e.to_string()))?
            .dangerous()
            .with_custom_certificate_verifier(verifier);
        let config = match identity {
            Some(id) => config
                .with_client_auth_cert(
                    vec![CertificateDer::from(id.cert_der.clone())],
                    PrivateKeyDer::Pkcs8(id.key_der.clone().into()),
                )
                .map_err(|e| LanError::Config(e.to_string()))?,
            None => config.with_no_client_auth(),
        };
        builder = builder.use_preconfigured_tls(config);
    }
    builder.build().map_err(LanError::from)
}

/// The certificate verifier for the self-signed case: the peer's certificate is pinned by its
/// SHA-256 fingerprint and nothing else, and the handshake signature is checked through the crypto
/// provider, which proves the peer holds that certificate's private key.
#[derive(Debug)]
struct FingerprintVerifier {
    expected: Option<String>,
    provider: Arc<CryptoProvider>,
}

impl ServerCertVerifier for FingerprintVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> std::result::Result<ServerCertVerified, TlsError> {
        if let Some(expected) = &self.expected {
            let actual = hex_lower(&Sha256::digest(end_entity.as_ref()));
            if &actual != expected {
                return Err(TlsError::General("对端证书指纹不匹配".to_string()));
            }
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// The client-certificate verifier behind required mTLS. With self-signed certificates there is
/// no CA to chain to, so any **structurally valid** certificate is accepted and rustls's handshake
/// signature check is what proves the peer holds the key. The peer's identity - TOFU on the
/// fingerprint - is decided in the application layer.
#[derive(Debug)]
struct AnyClientCertVerifier {
    provider: Arc<CryptoProvider>,
}

impl ClientCertVerifier for AnyClientCertVerifier {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _now: UnixTime,
    ) -> std::result::Result<ClientCertVerified, TlsError> {
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// The peer client certificate's fingerprint as verified by the TLS handshake (SHA-256, lowercase
/// hex). It goes into the request extensions for the handlers to decide trust on, in place of the
/// `info.fingerprint` a peer reports about itself.
#[derive(Clone, Debug)]
pub struct PeerFingerprint(pub String);

/// The service wrapper that puts each connection's verified fingerprint into the request
/// extensions.
#[derive(Clone)]
pub struct WithPeerFingerprint<S> {
    inner: S,
    fp: Option<String>,
}

impl<S, B> tower_service::Service<axum::http::Request<B>> for WithPeerFingerprint<S>
where
    S: tower_service::Service<axum::http::Request<B>>,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = S::Future;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<std::result::Result<(), Self::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, mut req: axum::http::Request<B>) -> Self::Future {
        if let Some(fp) = &self.fp {
            req.extensions_mut().insert(PeerFingerprint(fp.clone()));
        }
        self.inner.call(req)
    }
}

/// Sits on top of `RustlsAcceptor`: once the handshake is done it takes the verified client
/// certificate, computes the fingerprint and puts it into the request extensions. This is where
/// mTLS actually lands - it is how the receiver comes to hold a **cryptographically trustworthy**
/// identity for the peer.
#[derive(Clone)]
pub struct PeerCertAcceptor {
    inner: RustlsAcceptor,
}

impl PeerCertAcceptor {
    pub fn new(config: RustlsConfig) -> Self {
        Self {
            inner: RustlsAcceptor::new(config),
        }
    }
}

impl<S> Accept<TcpStream, S> for PeerCertAcceptor
where
    S: Send + 'static,
{
    type Stream = TlsStream<TcpStream>;
    type Service = WithPeerFingerprint<S>;
    type Future = Pin<Box<dyn Future<Output = io::Result<(Self::Stream, Self::Service)>> + Send>>;

    fn accept(&self, stream: TcpStream, service: S) -> Self::Future {
        let inner = self.inner.clone();
        Box::pin(async move {
            let (stream, service) = inner.accept(stream, service).await?;
            let fp = stream
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|certs| certs.first())
                .map(|cert| hex_lower(&Sha256::digest(cert.as_ref())));
            Ok((stream, WithPeerFingerprint { inner: service, fp }))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_is_persistent_with_hex_fingerprint() {
        let dir = tempfile::tempdir().unwrap();
        let first = Identity::load_or_create(dir.path()).unwrap();
        assert_eq!(first.fingerprint.len(), 64);
        assert!(first.fingerprint.chars().all(|c| c.is_ascii_hexdigit()));
        // Loading again must give back the same identity, because it is persisted.
        let second = Identity::load_or_create(dir.path()).unwrap();
        assert_eq!(first.fingerprint, second.fingerprint);
        assert_eq!(first.cert_der, second.cert_der);
    }
}
