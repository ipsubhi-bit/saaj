plugins { id("com.android.application") }

android {
    namespace = "app.saaj"
    compileSdk = 36
    defaultConfig {
        applicationId = "app.saaj"
        minSdk = 26
        targetSdk = 36
        versionCode = 5
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        versionName = "0.1.2.3"
        // Build with -PsaajServer=https://your-address to change where the app connects first.
        buildConfigField("String", "SERVER", "\"${providers.gradleProperty("saajServer").getOrElse("https://saaj.ekrita-relay.workers.dev")}\"")
    }
    buildFeatures { buildConfig = true }
    buildTypes { release { isMinifyEnabled = false; signingConfig = signingConfigs.getByName("debug") } }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.media3:media3-exoplayer:1.7.1")
    implementation("androidx.media3:media3-session:1.7.1")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
}
