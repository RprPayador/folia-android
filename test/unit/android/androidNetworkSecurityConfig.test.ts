import fs from 'node:fs';
import path from 'node:path';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';

// Verifies Android network_security_config.xml and AndroidManifest.xml cleartext security contracts.

const ANDROID_MAIN_DIR = path.resolve(process.cwd(), 'android/app/src/main');
const NETWORK_SECURITY_CONFIG_PATH = path.join(ANDROID_MAIN_DIR, 'res/xml/network_security_config.xml');
const ANDROID_MANIFEST_PATH = path.join(ANDROID_MAIN_DIR, 'AndroidManifest.xml');
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
const EXPECTED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

const getRootElement = (filePath: string): XmlElement => {
    const raw = fs.readFileSync(filePath, 'utf8');
    const doc = new DOMParser().parseFromString(raw, 'application/xml');
    const root = doc.documentElement;
    if (!root) {
        throw new Error(`Expected root element in ${filePath}`);
    }
    return root;
};

const getDirectChildElements = (parent: XmlElement, tagName: string): XmlElement[] => {
    const result: XmlElement[] = [];
    const nodes = parent.childNodes;
    for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes.item(i);
        if (node && node.nodeType === 1 && (node as XmlElement).tagName === tagName) {
            result.push(node as XmlElement);
        }
    }
    return result;
};

describe('Android network security config contract', () => {
    it('disables global cleartext traffic in base-config and trusts system certificates', () => {
        const root = getRootElement(NETWORK_SECURITY_CONFIG_PATH);
        expect(root.tagName).toBe('network-security-config');

        const baseConfigs = getDirectChildElements(root, 'base-config');
        expect(baseConfigs).toHaveLength(1);

        const baseConfig = baseConfigs[0];
        expect(baseConfig?.getAttribute('cleartextTrafficPermitted')).toBe('false');

        const trustAnchors = baseConfig ? getDirectChildElements(baseConfig, 'trust-anchors') : [];
        expect(trustAnchors.length).toBeGreaterThan(0);

        const certSources = trustAnchors
            .flatMap((anchor) => getDirectChildElements(anchor, 'certificates'))
            .map((cert) => cert.getAttribute('src'));
        expect(certSources).toContain('system');
    });

    it('explicitly allows cleartext HTTP only for device-local loopback hosts (127.0.0.1 and localhost)', () => {
        const root = getRootElement(NETWORK_SECURITY_CONFIG_PATH);
        const domainConfigs = getDirectChildElements(root, 'domain-config');

        const cleartextHosts = new Set<string>();
        for (const config of domainConfigs) {
            if (config.getAttribute('cleartextTrafficPermitted') !== 'true') {
                continue;
            }
            const domainEls = getDirectChildElements(config, 'domain');
            expect(domainEls.length).toBeGreaterThan(0);

            for (const domainEl of domainEls) {
                const host = (domainEl.textContent ?? '').trim();
                expect(host.length).toBeGreaterThan(0);
                expect(domainEl.getAttribute('includeSubdomains')).toBe('false');
                expect(EXPECTED_LOOPBACK_HOSTS.has(host)).toBe(true);
                cleartextHosts.add(host);
            }
        }

        expect(cleartextHosts).toEqual(EXPECTED_LOOPBACK_HOSTS);
    });

    it('binds @xml/network_security_config in AndroidManifest.xml without enabling global usesCleartextTraffic', () => {
        const root = getRootElement(ANDROID_MANIFEST_PATH);
        const applications = getDirectChildElements(root, 'application');
        expect(applications).toHaveLength(1);

        const app = applications[0];
        expect(app?.getAttributeNS(ANDROID_NS, 'networkSecurityConfig')).toBe('@xml/network_security_config');
        expect((app?.getAttributeNS(ANDROID_NS, 'usesCleartextTraffic') ?? '').toLowerCase()).not.toBe('true');
    });
});
