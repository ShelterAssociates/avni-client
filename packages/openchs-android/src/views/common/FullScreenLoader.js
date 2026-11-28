import React from "react";
import {ActivityIndicator, Text, View} from "react-native";
import CHSContainer from "./CHSContainer";
import AppHeader from "./AppHeader";

export default function FullScreenLoader({title, onBack, backgroundColor, message}) {
    return (
        <CHSContainer style={backgroundColor ? {backgroundColor} : undefined}>
            {title != null && <AppHeader title={title} func={onBack}/>}
            <View style={{flex: 1, justifyContent: 'center', alignItems: 'center'}}>
                <ActivityIndicator size="large"/>
                {message != null && <Text style={{marginTop: 12, color: '#555'}}>{message}</Text>}
            </View>
        </CHSContainer>
    );
}
