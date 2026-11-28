import React, {useEffect, useState} from "react";
import {BackHandler, Modal, StyleSheet, Text, TouchableOpacity, View} from "react-native";
import DeviceInfo from "react-native-device-info";
import Colors from "../primitives/Colors";
import {loadAppStatus, onAppStatus} from "../../gis/appStatus";
import {updateVerdict} from "../../gis/appVersion";

const DEFAULT_MESSAGE = "This version of the app is no longer supported. Please install the latest version shared by the developer, then open the app again.";

export default function AppUpdateGate({children}) {
    const [status, setStatus] = useState(null);
    const [dismissed, setDismissed] = useState(false);

    useEffect(() => {
        loadAppStatus().then(stored => stored && setStatus(stored));
        return onAppStatus(next => {
            setDismissed(false);
            setStatus(next);
        });
    }, []);

    const verdict = updateVerdict({installed: DeviceInfo.getVersion(), status, isDev: __DEV__});
    return (
        <>
            {children}
            {verdict.type === "blocked" && (
                <Modal transparent={false} animationType="fade" onRequestClose={() => {}}>
                    <View style={styles.screen}>
                        <Text style={styles.title}>Update required</Text>
                        <Text style={styles.message}>{verdict.message || DEFAULT_MESSAGE}</Text>
                        <Text style={styles.versions}>Installed: {verdict.installed}    Required: {verdict.required} or newer</Text>
                        <TouchableOpacity style={styles.button} onPress={() => BackHandler.exitApp()}>
                            <Text style={styles.buttonText}>Close app</Text>
                        </TouchableOpacity>
                    </View>
                </Modal>
            )}
            {verdict.type === "reminder" && !dismissed && (
                <Modal transparent animationType="fade" onRequestClose={() => setDismissed(true)}>
                    <View style={styles.backdrop}>
                        <View style={styles.card}>
                            <Text style={styles.cardTitle}>New version available</Text>
                            <Text style={styles.message}>
                                Version {verdict.latest} is available (you have {verdict.installed}). Ask the developer to share it.
                            </Text>
                            <TouchableOpacity style={styles.button} onPress={() => setDismissed(true)}>
                                <Text style={styles.buttonText}>OK</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </Modal>
            )}
        </>
    );
}

const styles = StyleSheet.create({
    screen: {flex: 1, justifyContent: "center", padding: 32, backgroundColor: Colors.cardBackgroundColor, gap: 16},
    title: {fontSize: 22, fontWeight: "600", color: Colors.DefaultPrimaryColor},
    message: {fontSize: 16, lineHeight: 22, color: Colors.DefaultPrimaryColor},
    versions: {fontSize: 13, color: Colors.SecondaryText},
    button: {alignSelf: "flex-start", backgroundColor: Colors.ActionButtonColor, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 4, marginTop: 8},
    buttonText: {color: Colors.TextOnPrimaryColor, fontSize: 16, fontWeight: "500"},
    backdrop: {flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", padding: 24},
    card: {backgroundColor: Colors.cardBackgroundColor, borderRadius: 8, padding: 20, gap: 12},
    cardTitle: {fontSize: 18, fontWeight: "600", color: Colors.DefaultPrimaryColor},
});
