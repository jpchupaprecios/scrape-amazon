<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

class CreateAmazonGuestCookiesTable extends Migration
{
    public function up()
    {
        Schema::create('amazon_guest_cookies', function (Blueprint $table) {
            $table->id();
            $table->string('session_id', 30);
            $table->string('ubid_main', 30);
            $table->string('cookie_string', 1024);

            $table->timestamp('created_at')->useCurrent();   // ok
            $table->dateTime('expires_at');                 //  ←  cambio de TIMESTAMP a DATETIME
            // ó $table->timestamp('expires_at')->nullable();

            $table->dateTime('used_at')->nullable();
            $table->boolean('is_active')->default(true);
        });
    }

    public function down()
    {
        Schema::dropIfExists('amazon_guest_cookies');
    }
}
