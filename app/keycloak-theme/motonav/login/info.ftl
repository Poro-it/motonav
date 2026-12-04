<#-- Keycloak's "info" page: shown after an email address is confirmed, a password is set, and the like.
     Keycloak's own page stops here with a small link. Ours goes on to MotoNav by itself, so a rider who
     opened the confirmation mail lands on the sign-in (or straight in the app when already signed in).
     It only waits for a click when Keycloak asks for one (actionUri: "click here to proceed"). -->
<#import "template.ftl" as layout>
<#assign onward = "">
<#if !(skipLink??)>
    <#if pageRedirectUri?has_content>
        <#assign onward = pageRedirectUri>
    <#elseif !(actionUri?has_content) && (client.baseUrl)?has_content>
        <#assign onward = client.baseUrl>
    </#if>
</#if>
<@layout.registrationLayout displayMessage=false; section>
    <#if section = "header">
        <#if messageHeader??>
            ${kcSanitize(msg("${messageHeader}"))?no_esc}
        <#else>
        ${message.summary}
        </#if>
    <#elseif section = "form">
    <div id="kc-info-message">
        <p class="instruction">${message.summary}<#if requiredActions??><#list requiredActions>: <b><#items as reqActionItem>${kcSanitize(msg("requiredAction.${reqActionItem}"))?no_esc}<#sep>, </#items></b></#list><#else></#if></p>
        <#if skipLink??>
        <#else>
            <#if onward?has_content>
                <meta http-equiv="refresh" content="3;url=${onward}">
                <p>Taking you to MotoNav. <a href="${onward}">Continue now</a></p>
            <#elseif actionUri?has_content>
                <p><a href="${actionUri}">${kcSanitize(msg("proceedWithAction"))?no_esc}</a></p>
            </#if>
        </#if>
    </div>
    </#if>
</@layout.registrationLayout>
